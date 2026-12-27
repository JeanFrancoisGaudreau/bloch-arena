import type { TissueModel, VolumeData } from '../types/mri';

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const sigmoid = (x: number): number => 1 / (1 + Math.exp(-clamp(x, -18, 18)));

/**
 * Build a fast physics-inspired per-voxel relaxation tissue model (rho, T1, T2, fatWeight)
 * from 4 co-registered real patient MRI volumes. Preserves 100% of authentic voxel micro-texture.
 */
export const buildTissueModelFromVolumes = (vols: {
  t1: VolumeData;
  t2: VolumeData;
  pd: VolumeData;
  ir: VolumeData;
  irKind: 'FLAIR' | 'STIR';
}): TissueModel => {
  const { t1, t2, pd, ir, irKind } = vols;
  const n = t1.data.length;
  const rho = new Uint16Array(n);
  const t1Ms = new Uint16Array(n);
  const t2Ms = new Uint16Array(n);
  const fatWeight = new Uint8Array(n);
  const fluidWeight = new Uint8Array(n);

  const dT1 = t1.data;
  const dT2 = t2.data;
  const dPD = pd.data;
  const dIR = ir.data;

  for (let i = 0; i < n; i++) {
    const v1 = dT1[i] > 0 ? dT1[i] / 4095 : 0;
    const v2 = dT2[i] > 0 ? dT2[i] / 4095 : 0;
    const vp = dPD[i] > 0 ? dPD[i] / 4095 : 0;
    const vi = dIR[i] > 0 ? dIR[i] / 4095 : 0;

    const maxSig = v1 > v2 ? (v1 > vp ? v1 : vp) : v2 > vp ? v2 : vp;
    if (maxSig < 0.018) {
      rho[i] = 0;
      t1Ms[i] = 1000;
      t2Ms[i] = 40;
      fatWeight[i] = 0;
      fluidWeight[i] = 0;
      continue;
    }

    // Fluid probability: bright on T2, dark on T1 (and suppressed on FLAIR for Brain)
    let wFluid = sigmoid((v2 - 0.54) * 10) * sigmoid((v2 - v1 - 0.22) * 11);
    if (irKind === 'FLAIR') {
      wFluid = Math.max(wFluid, sigmoid((v2 - 0.48) * 10) * sigmoid((v2 - vi - 0.22) * 11));
    }

    // Fat/marrow probability: bright on T1, strongly suppressed on STIR
    let wFat = sigmoid((v1 - 0.58) * 10) * sigmoid((0.72 - v2) * 6);
    if (irKind === 'STIR') {
      wFat = Math.max(wFat * 0.7, sigmoid((v1 - 0.52) * 11) * sigmoid((v1 - vi - 0.22) * 11));
    }

    if (wFluid > 0.45 && wFluid >= wFat) {
      wFat *= 1 - wFluid;
    } else if (wFat > 0.45) {
      wFluid *= 1 - wFat;
    }

    // Soft-tissue T1 & T2 mapped across wider clinical ranges so TR/TE strongly separate liver, spleen, kidney, disc, muscle
    const softT1 = 340 + (1 - clamp(v1 * 1.12, 0, 1)) * 1120;
    const softT2 = 26 + clamp(v2 * 1.12, 0, 1) * 130;

    const wSoft = clamp(1 - wFluid - wFat, 0, 1);
    const estT1 = wSoft * softT1 + wFat * 250 + wFluid * 3400;
    const estT2 = wSoft * softT2 + wFat * 68 + wFluid * 1600;

    const softRho = clamp(0.45 * vp + 0.30 * v1 + 0.32 * v2, 0.02, 1.0);
    const estRho = clamp(wSoft * softRho + wFat * (0.76 + 0.24 * v1) + wFluid * (0.90 + 0.10 * v2), 0, 1);

    rho[i] = Math.round(estRho * 4095);
    t1Ms[i] = Math.round(clamp(estT1, 180, 3800));
    t2Ms[i] = Math.round(clamp(estT2, 20, 1850));
    fatWeight[i] = Math.round(clamp(wFat, 0, 1) * 255);
    fluidWeight[i] = Math.round(clamp(wFluid, 0, 1) * 255);
  }

  return {
    dims: [...t1.dims] as [number, number, number],
    spacingMm: [...t1.spacingMm] as [number, number, number],
    voxelToWorld: [...t1.voxelToWorld] as TissueModel['voxelToWorld'],
    worldToVoxel: [...t1.worldToVoxel] as TissueModel['worldToVoxel'],
    rho,
    t1Ms,
    t2Ms,
    fatWeight,
    fluidWeight,
  };
};

export interface ContrastSynthParams {
  trMs: number;
  teMs: number;
  /** TI in ms: <= 0 disables inversion pulse (standard SE/FSE); > 0 applies Inversion Recovery. */
  tiMs: number;
  etl: number;
}

/**
 * Synthesize a continuous TR/TE/TI/ETL-weighted 3D VolumeData from a TissueModel
 * using precomputed 1D lookup tables (~6 ms for a 5M voxel volume).
 */
export const synthesizeVolumeForParams = (
  model: TissueModel,
  params: ContrastSynthParams
): VolumeData => {
  const { trMs, teMs, tiMs, etl } = params;
  const safeTr = Math.max(50, trMs);
  const safeTe = Math.max(1, teMs);
  const useIr = tiMs > 0;
  const safeTi = Math.max(1, tiMs);
  const fatBoostMs = Math.min(42, Math.max(0, etl - 1) * 1.8);

  const t1Lut = new Float32Array(3801);
  for (let t = 1; t <= 3800; t++) {
    if (!useIr) {
      t1Lut[t] = 1 - Math.exp(-safeTr / t);
    } else {
      t1Lut[t] = Math.abs(
        1 - 2 * Math.exp(-safeTi / t) + Math.exp(-Math.max(safeTr, safeTi + safeTe) / t)
      );
    }
  }

  const t2Lut = new Float32Array(1851);
  for (let t = 1; t <= 1850; t++) {
    t2Lut[t] = Math.exp(-safeTe / t);
  }

  const n = model.rho.length;
  const out = new Int16Array(n);
  const rhoArr = model.rho;
  const t1Arr = model.t1Ms;
  const t2Arr = model.t2Ms;
  const fatArr = model.fatWeight;

  const GAIN = 1.15;
  const minVal = 0;
  let maxVal = 0;

  for (let i = 0; i < n; i++) {
    const r = rhoArr[i];
    if (r === 0) continue;

    const e1 = t1Lut[t1Arr[i]];
    const fw = fatArr[i];
    let t2Idx = t2Arr[i];
    if (fw > 40 && fatBoostMs > 0.5) {
      t2Idx = Math.min(1850, Math.round(t2Idx + (fw / 255) * fatBoostMs));
    }
    const e2 = t2Lut[t2Idx];
    let val = Math.round(r * e1 * e2 * GAIN);
    if (val > 4095) val = 4095;
    out[i] = val;
    if (val > maxVal) maxVal = val;
  }

  return {
    dims: [...model.dims] as [number, number, number],
    spacingMm: [...model.spacingMm] as [number, number, number],
    voxelToWorld: [...model.voxelToWorld] as VolumeData['voxelToWorld'],
    worldToVoxel: [...model.worldToVoxel] as VolumeData['worldToVoxel'],
    data: out,
    minVal,
    maxVal: Math.max(1, maxVal),
  };
};
