import type {
  AcquiredSlice,
  AcquiredStack,
  AnatomyId,
  SequenceParams,
  Vec3,
  VolumeData,
  VolumeId,
} from '../types/mri';
import { getEncodingAxes, getSlicePlane } from './geometry';
import { computeSequenceKPIs } from './kpis';
import { addScaled, applyMat4Dir, applyMat4Point } from './vec3';

/** Fast seeded PRNG (Mulberry32) for deterministic noise tests & reproducible scans */
const mulberry32 = (seed: number): (() => number) => {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const sampleTrilinear = (
  data: Int16Array,
  nx: number,
  ny: number,
  nz: number,
  strideZ: number,
  vx: number,
  vy: number,
  vz: number
): number => {
  if (vx < 0 || vy < 0 || vz < 0 || vx > nx - 1 || vy > ny - 1 || vz > nz - 1) {
    return 0;
  }
  const ix = vx | 0;
  const iy = vy | 0;
  const iz = vz | 0;
  const ix1 = ix + 1 < nx ? ix + 1 : ix;
  const iy1 = iy + 1 < ny ? iy + 1 : iy;
  const iz1 = iz + 1 < nz ? iz + 1 : iz;

  const fx = vx - ix;
  const fy = vy - iy;
  const fz = vz - iz;
  const ifx = 1 - fx;
  const ify = 1 - fy;

  const z0 = iz * strideZ;
  const z1 = iz1 * strideZ;
  const y0 = iy * nx;
  const y1 = iy1 * nx;

  const c000 = data[z0 + y0 + ix];
  const c100 = data[z0 + y0 + ix1];
  const c010 = data[z0 + y1 + ix];
  const c110 = data[z0 + y1 + ix1];
  const c001 = data[z1 + y0 + ix];
  const c101 = data[z1 + y0 + ix1];
  const c011 = data[z1 + y1 + ix];
  const c111 = data[z1 + y1 + ix1];

  const c00 = c000 * ifx + c100 * fx;
  const c10 = c010 * ifx + c110 * fx;
  const c01 = c001 * ifx + c101 * fx;
  const c11 = c011 * ifx + c111 * fx;

  const c0 = c00 * ify + c10 * fy;
  const c1 = c01 * ify + c11 * fy;
  return c0 * (1 - fz) + c1 * fz;
};

/** Apply mild 1D 3-tap blur along the Phase-Encoding axis to simulate high-ETL T2 decay softening. */
const applyEtlPhaseBlur = (
  buf: Float32Array,
  w: number,
  h: number,
  isColPhase: boolean,
  alpha: number
) => {
  if (alpha <= 0.005) return;
  const copy = new Float32Array(buf);
  const centerW = 1 - 2 * alpha;
  if (isColPhase) {
    // Phase runs vertically (along row r)
    for (let r = 1; r < h - 1; r++) {
      const rOff = r * w;
      const rUp = rOff - w;
      const rDn = rOff + w;
      for (let c = 0; c < w; c++) {
        buf[rOff + c] = copy[rUp + c] * alpha + copy[rOff + c] * centerW + copy[rDn + c] * alpha;
      }
    }
  } else {
    // Phase runs horizontally (along col c)
    for (let r = 0; r < h; r++) {
      const rOff = r * w;
      for (let c = 1; c < w - 1; c++) {
        buf[rOff + c] =
          copy[rOff + c - 1] * alpha + copy[rOff + c] * centerW + copy[rOff + c + 1] * alpha;
      }
    }
  }
};

export interface ResliceOptions {
  sequenceId?: string;
  sequenceName?: string;
  anatomy?: AnatomyId;
  volumeId?: VolumeId;
  disableNoise?: boolean;
  isScout?: boolean;
  seed?: number;
  disableWrap?: boolean;
  maxThicknessTaps?: number;
  /** Override rectangular scout output dimensions */
  forceOutW?: number;
  forceOutH?: number;
}

/**
 * Core non-physics 3D MPR oblique reslicer with:
 * - Slab-thickness partial-volume averaging (odd taps up to 9)
 * - In-plane anti-aliasing box filter for low matrix sizes
 * - Periodic Phase-Encoding wrap-around (aliasing/foldover) along +/- v
 * - Mild FSE ETL phase-encoding T2-decay softening
 * - Realistic calibrated Rician noise (dramatic NEX 1 -> 2 -> 4 -> 8 improvement!)
 */
export const resliceStack = (
  volume: VolumeData,
  params: SequenceParams,
  options: ResliceOptions = {}
): AcquiredStack => {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const { geometry } = params;
  const kpis = computeSequenceKPIs(params);
  const enc = getEncodingAxes(geometry);

  const [nx, ny, nz] = volume.dims;
  const strideZ = nx * ny;
  const data = volume.data;
  const w2v = volume.worldToVoxel;

  const isColPhase = geometry.phaseAxis === 'col';
  const outW = options.forceOutW ?? (isColPhase ? kpis.matrixRead : kpis.matrixPhase);
  const outH = options.forceOutH ?? (isColPhase ? kpis.matrixPhase : kpis.matrixRead);
  const widthMm = enc.widthMm;
  const heightMm = enc.heightMm;

  const stepColMm = widthMm / outW;
  const stepRowMm = heightMm / outH;
  const meanVoxSpacing = (volume.spacingMm[0] + volume.spacingMm[1] + volume.spacingMm[2]) / 3;

  const aaCol = !options.isScout && stepColMm > meanVoxSpacing * 1.65 ? 2 : 1;
  const aaRow = !options.isScout && stepRowMm > meanVoxSpacing * 1.65 ? 2 : 1;
  const aaOffsetsCol = aaCol === 2 ? [-0.25, 0.25] : [0];
  const aaOffsetsRow = aaRow === 2 ? [-0.25, 0.25] : [0];
  const aaWeight = 1 / (aaCol * aaRow);

  const maxTaps = options.maxThicknessTaps ?? 9;
  const rawTaps = Math.max(1, Math.ceil(geometry.sliceThickness / 0.75));
  const oddTaps = rawTaps % 2 === 0 ? Math.min(maxTaps, rawTaps + 1) : rawTaps;
  const numTaps = geometry.sliceThickness <= 1.1 ? 1 : Math.min(maxTaps, oddTaps);
  const tapOffsetsMm: number[] = [];
  if (numTaps === 1) {
    tapOffsetsMm.push(0);
  } else {
    for (let t = 0; t < numTaps; t++) {
      tapOffsetsMm.push(((t / (numTaps - 1)) - 0.5) * geometry.sliceThickness);
    }
  }
  const tapWeight = 1 / numTaps;

  const rowStepVox = applyMat4Dir(w2v, [
    geometry.e1[0] * stepColMm,
    geometry.e1[1] * stepColMm,
    geometry.e1[2] * stepColMm,
  ]);
  const colStepVox = applyMat4Dir(w2v, [
    geometry.e2[0] * stepRowMm,
    geometry.e2[1] * stepRowMm,
    geometry.e2[2] * stepRowMm,
  ]);
  const normalUnitVox = applyMat4Dir(w2v, geometry.normal);

  const wrapPeriodMm = enc.fovV * (1 + params.phaseOversampling);
  const wrapVecVox = applyMat4Dir(w2v, [
    enc.v[0] * wrapPeriodMm,
    enc.v[1] * wrapPeriodMm,
    enc.v[2] * wrapPeriodMm,
  ]);
  const enableWrap = !options.disableWrap && !options.isScout;
  const wrapShifts = enableWrap ? [-2, -1, 1, 2] : [];

  // Realistic receiver noise sigma driven by geometric SNR (independent of TR/TE/TI weighting)
  // so NEX 1 -> 2 -> 4 -> 8 visibly reduces grain on screen!
  const addNoise = !options.disableNoise && !options.isScout;
  const noiseSigma = addNoise ? Math.min(2800, 165 / Math.max(0.05, kpis.geomSnr)) : 0;
  const rng = mulberry32(options.seed ?? Math.floor((Date.now() ^ 0x9e3779b9) >>> 0));

  const etlBlurAlpha =
    !options.isScout && params.etl >= 12
      ? Math.min(0.24, (params.etl - 10) * 0.011)
      : 0;

  const slices: AcquiredSlice[] = [];
  const samplePool: number[] = [];

  for (let k = 0; k < geometry.numSlices; k++) {
    const plane = getSlicePlane(geometry, k);
    const out = new Float32Array(outW * outH);

    const topLeftWorld: Vec3 = addScaled(
      addScaled(plane.origin, geometry.e1, -widthMm * 0.5 + stepColMm * 0.5),
      geometry.e2,
      -heightMm * 0.5 + stepRowMm * 0.5
    );
    const baseOriginVox = applyMat4Point(w2v, topLeftWorld);

    const tapVoxOffsets: Array<[number, number, number]> = tapOffsetsMm.map((tm) => [
      normalUnitVox[0] * tm,
      normalUnitVox[1] * tm,
      normalUnitVox[2] * tm,
    ]);

    for (let r = 0; r < outH; r++) {
      const rowBaseX = baseOriginVox[0] + r * colStepVox[0];
      const rowBaseY = baseOriginVox[1] + r * colStepVox[1];
      const rowBaseZ = baseOriginVox[2] + r * colStepVox[2];
      const rowIdx = r * outW;

      for (let c = 0; c < outW; c++) {
        const px = rowBaseX + c * rowStepVox[0];
        const py = rowBaseY + c * rowStepVox[1];
        const pz = rowBaseZ + c * rowStepVox[2];

        let primary = 0;
        for (let ar = 0; ar < aaRow; ar++) {
          const or = aaOffsetsRow[ar];
          for (let ac = 0; ac < aaCol; ac++) {
            const oc = aaOffsetsCol[ac];
            const sx = px + oc * rowStepVox[0] + or * colStepVox[0];
            const sy = py + oc * rowStepVox[1] + or * colStepVox[1];
            const sz = pz + oc * rowStepVox[2] + or * colStepVox[2];

            let tapSum = 0;
            for (let t = 0; t < numTaps; t++) {
              const tv = tapVoxOffsets[t];
              tapSum += sampleTrilinear(
                data, nx, ny, nz, strideZ,
                sx + tv[0], sy + tv[1], sz + tv[2]
              );
            }
            primary += tapSum * tapWeight * aaWeight;
          }
        }

        let total = primary;
        if (enableWrap) {
          let wrapped = 0;
          for (let wIdx = 0; wIdx < wrapShifts.length; wIdx++) {
            const shift = wrapShifts[wIdx];
            const wx = px + shift * wrapVecVox[0];
            const wy = py + shift * wrapVecVox[1];
            const wz = pz + shift * wrapVecVox[2];
            if (wx >= 0 && wy >= 0 && wz >= 0 && wx <= nx - 1 && wy <= ny - 1 && wz <= nz - 1) {
              wrapped += sampleTrilinear(data, nx, ny, nz, strideZ, wx, wy, wz);
            }
          }
          if (wrapped > 0) {
            total = primary + wrapped * 0.92;
          }
        }

        out[rowIdx + c] = total;
      }
    }

    // Mild PE T2-decay softening for high ETL before noise injection
    if (etlBlurAlpha > 0) {
      applyEtlPhaseBlur(out, outW, outH, isColPhase, etlBlurAlpha);
    }

    // Inject calibrated Rician magnitude noise
    if (noiseSigma > 0.5) {
      for (let i = 0; i < out.length; i++) {
        const u1 = Math.max(1e-7, rng());
        const u2 = rng();
        const mag = Math.sqrt(-2 * Math.log(u1)) * noiseSigma;
        const angle = 6.283185307179586 * u2;
        const re = out[i] + mag * Math.cos(angle);
        const im = mag * Math.sin(angle);
        out[i] = Math.sqrt(re * re + im * im);
      }
    }

    if (k >= Math.floor(geometry.numSlices * 0.25) && k <= Math.ceil(geometry.numSlices * 0.75)) {
      const step = Math.max(1, Math.floor((outW * outH) / 600));
      for (let i = 0; i < out.length; i += step) {
        if (out[i] > 30) samplePool.push(out[i]);
      }
    }

    slices.push({
      index: k,
      width: outW,
      height: outH,
      widthMm,
      heightMm,
      data: out,
      plane,
    });
  }

  let autoWindow = 2800;
  let autoLevel = 1400;
  if (samplePool.length > 50) {
    samplePool.sort((a, b) => a - b);
    const pLow = samplePool[Math.floor(samplePool.length * 0.03)];
    const pHigh = samplePool[Math.floor(samplePool.length * 0.985)];
    autoWindow = Math.max(250, Math.round(pHigh - pLow * 0.45));
    autoLevel = Math.max(120, Math.round((pHigh + pLow * 0.3) * 0.5));
  }

  const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();

  return {
    sequenceId: options.sequenceId ?? `seq-${Date.now()}`,
    sequenceName: options.sequenceName ?? 'Sequence',
    anatomy: options.anatomy ?? 'brain',
    volumeId: options.volumeId,
    paramsSnapshot: {
      ...params,
      geometry: {
        ...geometry,
        center: [...geometry.center] as Vec3,
        e1: [...geometry.e1] as Vec3,
        e2: [...geometry.e2] as Vec3,
        normal: [...geometry.normal] as Vec3,
      },
    },
    kpis,
    slices,
    autoWindow,
    autoLevel,
    acquiredAt: Date.now(),
    isScout: options.isScout,
    computeMs: Math.round(t1 - t0),
  };
};
