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

export const computeSequenceKPIs = (params: SequenceParams): SequenceKPIs => {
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

  const sigEff = computeSignalEfficiency(trMs, teMs, tiMs);
  const snrRel = geomSnr * sigEff;

  // Minimum physically required concatenations from TR slice timing budget
  const useIr = tiMs > 0;
  const sliceTimeMs = Math.max(
    25,
    teMs + 14 + effectiveEtl * 2.5 + (useIr ? tiMs * 0.32 : 0)
  );
  const maxSlicesPerTr = Math.max(1, Math.floor(trMs / sliceTimeMs));
  const minRequiredConcat = Math.max(1, Math.ceil(geometry.numSlices / maxSlicesPerTr));
  const requestedConcat = Math.max(1, Math.min(8, Math.round(concatenations)));
  const effectiveConcat = Math.max(requestedConcat, minRequiredConcat);

  const peSteps = matrixPhase * (1 + phaseOversampling);
  const shots = Math.ceil(peSteps / effectiveEtl);
  // Strictly linear NEX scaling: doubling NEX exactly doubles Scan Time while SNR scales as sqrt(NEX)
  const scanTimeSeconds = shots * nex * effectiveConcat * (trMs / 1000);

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
    trMs,
    teMs,
    tiMs,
    etl: effectiveEtl,
    concatenations: requestedConcat,
    minRequiredConcat,
    effectiveConcat,
  };
};
