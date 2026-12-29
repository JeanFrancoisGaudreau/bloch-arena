import type { SequenceKPIs, SequenceParams } from '../types/mri';
import { getTotalSlabThicknessMm } from './geometry';

/** Reference voxel volume (mm^3) yielding 100% baseline relative geometric SNR. */
export const REF_VOXEL_VOLUME_MM3 = 3.0;

/** NEX threshold where √NEX SNR gains yield diminishing returns relative to linear scan time cost. */
export const NEX_DIMINISHING_RETURNS = 4;

export const formatScanTime = (seconds: number): string => {
  const s = Math.max(1, Math.round(seconds));
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
};

/** Reference soft-tissue magnetization weighting factor (T1=850 ms, T2=80 ms). */
export const computeSignalEfficiency = (
  trMs: number,
  teMs: number,
  tiMs: number
): number => {
  const t1Ref = 850;
  const t2Ref = 80;
  const e2 = Math.exp(-teMs / t2Ref);
  const e1 =
    tiMs <= 0
      ? 1 - Math.exp(-trMs / t1Ref)
      : Math.abs(1 - 2 * Math.exp(-tiMs / t1Ref) + Math.exp(-Math.max(trMs, tiMs + teMs) / t1Ref));
  return Math.max(0.08, Math.min(1.4, (e1 * e2) / 0.42));
};

/**
 * Time required to excite and read out a single slice block in multi-slice SE/FSE/IR.
 * Accounts for TE, RF/gradient overhead, echo-train duration (ETL), and IR inversion wait.
 */
export const computeSliceTimeMs = (
  teMs: number,
  tiMs: number,
  etl: number
): number => {
  const effectiveEtl = Math.max(1, Math.min(32, Math.round(etl)));
  const safeTe = Math.max(1, teMs);
  const irExtra = tiMs > 0 ? 25 + tiMs * 0.1 : 0;
  return Math.max(25, safeTe + 14 + Math.max(0, effectiveEtl - 1) * 2.5 + irExtra);
};

/**
 * Minimum physically achievable TR (ms) for a multi-slice acquisition split across
 * `concatenations` packages. Rounded up to 10 ms increments for clean clinical display.
 */
export const computeMinTrMs = (
  numSlices: number,
  concatenations: number,
  teMs: number,
  tiMs: number,
  etl: number
): number => {
  const nSlices = Math.max(1, Math.round(numSlices));
  const nConcat = Math.max(1, Math.min(8, Math.round(concatenations)));
  const slicesPerConcat = Math.ceil(nSlices / nConcat);
  const sliceTimeMs = computeSliceTimeMs(teMs, tiMs, etl);
  const multiSliceMin = slicesPerConcat * sliceTimeMs;
  const irSingleMin = tiMs > 0 ? tiMs + Math.max(1, teMs) + 30 : 0;
  const rawMin = Math.max(50, multiSliceMin, irSingleMin);
  return Math.ceil(rawMin / 10) * 10;
};

/**
 * Minimum concatenations (1..8) required so all `numSlices` fit within the given `trMs`.
 */
export const computeRequiredConcatForTr = (
  numSlices: number,
  trMs: number,
  teMs: number,
  tiMs: number,
  etl: number
): number => {
  const sliceTimeMs = computeSliceTimeMs(teMs, tiMs, etl);
  const maxSlicesPerTr = Math.max(1, Math.floor(Math.max(50, trMs) / sliceTimeMs));
  return Math.max(
    1,
    Math.min(8, Math.ceil(Math.max(1, Math.round(numSlices)) / maxSlicesPerTr))
  );
};

export const computeSequenceKPIs = (
  params: SequenceParams,
  baselineParams?: SequenceParams
): SequenceKPIs => {
  const {
    geometry,
    baseMatrix,
    nex,
    phaseOversampling,
    trMs,
    teMs,
    tiMs,
    etl,
    concatenations,
  } = params;

  const fovRead = geometry.fovRead;
  const fovPhase = geometry.fovPhase;
  const sqMatrix = Math.max(64, Math.min(512, Math.round(baseMatrix)));
  const matrixRead = sqMatrix;
  const matrixPhase = sqMatrix;

  const pixelReadMm = fovRead / matrixRead;
  const pixelPhaseMm = fovPhase / matrixPhase;
  const sliceThicknessMm = geometry.sliceThickness;
  const voxelVolumeMm3 = pixelReadMm * pixelPhaseMm * sliceThicknessMm;

  const effectiveEtl = Math.max(1, Math.min(32, Math.round(etl)));
  // Higher Echo Train Length increases receiver bandwidth / T2 decay weighting across k-space,
  // reducing relative SNR noticeably as ETL climbs.
  const etlSnrFactor = 1 / Math.sqrt(1 + 0.085 * Math.max(0, effectiveEtl - 1));
  const geomSnr =
    (voxelVolumeMm3 / REF_VOXEL_VOLUME_MM3) *
    Math.sqrt(nex * (matrixPhase / 256) * (1 + phaseOversampling)) *
    etlSnrFactor;

  // Multi-slice minimum TR & concatenation timing budget
  const requestedConcat = Math.max(1, Math.min(8, Math.round(concatenations)));
  const sliceTimeMs = computeSliceTimeMs(teMs, tiMs, effectiveEtl);
  const minTrMs = computeMinTrMs(geometry.numSlices, requestedConcat, teMs, tiMs, effectiveEtl);
  const effectiveTrMs = Math.max(trMs, minTrMs);
  const slicesPerConcat = Math.ceil(Math.max(1, geometry.numSlices) / requestedConcat);
  const maxSlicesPerTr = Math.max(1, Math.floor(effectiveTrMs / sliceTimeMs));
  const minRequiredConcat = Math.max(1, Math.ceil(geometry.numSlices / maxSlicesPerTr));
  const effectiveConcat = Math.max(requestedConcat, minRequiredConcat);

  const sigEff = computeSignalEfficiency(effectiveTrMs, teMs, tiMs);
  const rawSnrRel = geomSnr * sigEff;

  let snrRel = rawSnrRel;
  if (baselineParams) {
    const baseKpis = computeSequenceKPIs(baselineParams);
    snrRel = baseKpis.snrRel > 1e-6 ? rawSnrRel / baseKpis.snrRel : 1;
  }

  const peStepsBase = Math.ceil(matrixPhase / effectiveEtl);
  // Strictly linear scaling with NEX and (1 + phaseOversampling) while SNR scales as sqrt(NEX * (1 + phaseOversampling))
  const scanTimeSeconds =
    peStepsBase * (1 + phaseOversampling) * nex * effectiveConcat * (effectiveTrMs / 1000);

  return {
    matrixRead,
    matrixPhase,
    fovRead,
    fovPhase,
    pixelReadMm,
    pixelPhaseMm,
    sliceThicknessMm,
    sliceGapMm: geometry.sliceGap,
    totalCoverageMm: getTotalSlabThicknessMm(geometry),
    voxelVolumeMm3,
    geomSnr,
    snrRel,
    snrPercent: Math.round(snrRel * 100),
    isNexDiminishingReturns: nex >= NEX_DIMINISHING_RETURNS,
    scanTimeSeconds,
    scanTimeFormatted: formatScanTime(scanTimeSeconds),
    trMs: effectiveTrMs,
    teMs,
    tiMs,
    etl: effectiveEtl,
    concatenations: requestedConcat,
    minRequiredConcat,
    effectiveConcat,
    sliceTimeMs,
    minTrMs,
    slicesPerConcat,
    maxSlicesPerTr,
  };
};
