import { describe, expect, it } from 'vitest';
import {
  PHASE_OVERSAMPLING_STEPS,
  snapPhaseOversampling,
  type SequenceParams,
  type TissueModel,
  type VolumeData,
} from '../../types/mri';
import { buildTissueModelFromVolumes, synthesizeVolumeForParams } from '../contrastModel';
import {
  createStandardGeometry,
  directionToAnatomicalLabel,
  getEncodingAxes,
  getPhaseEncodingDropdownState,
  getPlaneEdgeLabels,
  getSlicePlane,
  intersectBoundedRectWithPlane,
  intersectTwoPlanesClipped,
  projectSatBandOntoViewport,
  projectSequenceOntoViewport,
  rotateGeometryAroundAxis,
} from '../geometry';
import {
  computeMinTrMs,
  computeRequiredConcatForTr,
  computeSequenceKPIs,
  NEX_DIMINISHING_RETURNS,
} from '../kpis';
import { areSequenceParamsUnchanged } from '../../store/useExamStore';
import { usePlanningStore } from '../../store/usePlanningStore';
import { BASE_NOISE_SIGMA, MAX_NOISE_SIGMA, resliceStack } from '../reslicer';
import { cross, dot, length, normalize } from '../vec3';

const createTestVolume = (nx: number, ny: number, nz: number, fill = 0): VolumeData => {
  const tx = -(nx - 1) * 0.5;
  const ty = -(ny - 1) * 0.5;
  const tz = -(nz - 1) * 0.5;
  const data = new Int16Array(nx * ny * nz);
  if (fill !== 0) data.fill(fill);
  return {
    dims: [nx, ny, nz],
    spacingMm: [1, 1, 1],
    voxelToWorld: [1, 0, 0, tx, 0, 1, 0, ty, 0, 0, 1, tz, 0, 0, 0, 1],
    worldToVoxel: [1, 0, 0, -tx, 0, 1, 0, -ty, 0, 0, 1, -tz, 0, 0, 0, 1],
    data,
    minVal: 0,
    maxVal: 4000,
  };
};

const baseParams = (override?: Partial<SequenceParams>): SequenceParams => ({
  trMs: 4000,
  teMs: 95,
  tiMs: 0,
  etl: 12,
  concatenations: 1,
  geometry: createStandardGeometry('axial', 220, 220),
  baseMatrix: 256,
  nex: 1,
  phaseOversampling: 0,
  ...override,
});

describe('3D RAS Geometry & Independent FOV', () => {
  it('standard Axial, Sagittal, Coronal presets are right-handed orthonormal and properly labeled', () => {
    const ax = getSlicePlane(createStandardGeometry('axial', 200, 180), 10);
    expect(getPlaneEdgeLabels(ax)).toEqual({ left: 'R', right: 'L', top: 'A', bottom: 'P' });
    expect(dot(ax.rowDir, ax.colDir)).toBeCloseTo(0, 10);
    expect(cross(ax.rowDir, ax.colDir)).toEqual([0, 0, 1]);

    const sag = getSlicePlane(createStandardGeometry('sagittal', 200, 300), 10);
    expect(getPlaneEdgeLabels(sag)).toEqual({ left: 'A', right: 'P', top: 'S', bottom: 'I' });
    expect(cross(sag.rowDir, sag.colDir)).toEqual([1, 0, 0]);

    const cor = getSlicePlane(createStandardGeometry('coronal', 200, 300), 10);
    expect(getPlaneEdgeLabels(cor)).toEqual({ left: 'R', right: 'L', top: 'S', bottom: 'I' });
    const corN = cross(cor.rowDir, cor.colDir);
    expect(corN[0]).toBeCloseTo(0, 10);
    expect(corN[1]).toBeCloseTo(-1, 10);
    expect(corN[2]).toBeCloseTo(0, 10);
  });

  it('keeps FOV Read and FOV Phase completely independent', () => {
    const g1 = createStandardGeometry('axial', 180, 240);
    const g2 = { ...g1, fovRead: 320 };
    expect(getEncodingAxes(g2).fovU).toBe(320);
    expect(getEncodingAxes(g2).fovV).toBe(240);
    const k1 = computeSequenceKPIs(baseParams({ geometry: g1 }));
    const k2 = computeSequenceKPIs(baseParams({ geometry: g2 }));
    expect(k2.fovRead).toBe(320);
    expect(k2.fovPhase).toBe(k1.fovPhase);
    expect(k2.fovPhase).toBe(240);
  });

  it('uses Base Matrix identically for both Read and Phase', () => {
    const k = computeSequenceKPIs(baseParams({ baseMatrix: 320 }));
    expect(k.matrixRead).toBe(320);
    expect(k.matrixPhase).toBe(320);
    const k2 = computeSequenceKPIs(baseParams({ baseMatrix: 192 }));
    expect(k2.matrixRead).toBe(192);
    expect(k2.matrixPhase).toBe(192);
  });

  it('keeps Sagittal nose pointing LEFT (A on left, S on top) after 90-deg rotations from Axial or Coronal', () => {
    const axStart = createStandardGeometry('axial', 220, 220);
    for (const ang of [Math.PI / 2, -Math.PI / 2]) {
      const sag = rotateGeometryAroundAxis(axStart, [0, -1, 0], ang);
      const plane = getSlicePlane(sag, 0);
      expect(getPlaneEdgeLabels(plane)).toEqual({ left: 'A', right: 'P', top: 'S', bottom: 'I' });
      const n = cross(sag.e1, sag.e2);
      expect(n[0]).toBeCloseTo(sag.normal[0], 10);
      expect(n[1]).toBeCloseTo(sag.normal[1], 10);
      expect(n[2]).toBeCloseTo(sag.normal[2], 10);
    }

    const corStart = createStandardGeometry('coronal', 220, 220);
    for (const ang of [Math.PI / 2, -Math.PI / 2]) {
      const sag = rotateGeometryAroundAxis(corStart, [0, 0, 1], ang);
      const plane = getSlicePlane(sag, 0);
      expect(getPlaneEdgeLabels(plane)).toEqual({ left: 'A', right: 'P', top: 'S', bottom: 'I' });
      const n = cross(sag.e1, sag.e2);
      expect(n[0]).toBeCloseTo(sag.normal[0], 10);
      expect(n[1]).toBeCloseTo(sag.normal[1], 10);
      expect(n[2]).toBeCloseTo(sag.normal[2], 10);
    }
  });

  it('produces combined oblique labels & maintains orthonormality under Rodrigues rotations', () => {
    expect(directionToAnatomicalLabel([1, 1, 0])).toBe('RA');
    let g = createStandardGeometry('axial', 220, 220);
    const axes: Array<[number, number, number]> = [[1, 0, 0], [0, 1, 0], [0.3, -0.7, 0.6]];
    for (let i = 0; i < 40; i++) {
      g = rotateGeometryAroundAxis(g, normalize(axes[i % axes.length]), 0.17);
    }
    expect(Math.abs(dot(g.e1, g.e2))).toBeLessThan(1e-12);
    expect(Math.abs(length(g.normal) - 1)).toBeLessThan(1e-12);
  });

  it('computes exact 30-degree oblique plane-plane intersections & cross-ref lines', () => {
    const ax = getSlicePlane(createStandardGeometry('axial', 240, 240), 0);
    ax.origin = [0, 0, 0];
    let sag = { ...createStandardGeometry('sagittal', 160, 160), numSlices: 5, sliceThickness: 2, sliceGap: 2 };
    sag = rotateGeometryAroundAxis(sag, [0, 0, 1], Math.PI / 6);
    const seg = intersectBoundedRectWithPlane(sag.center, sag.e1, sag.e2, 80, 80, ax);
    expect(seg).not.toBeNull();
    expect(Math.hypot(seg!.b.x - seg!.a.x, seg!.b.y - seg!.a.y)).toBeCloseTo(160, 3);
    const ov = projectSequenceOntoViewport(ax, sag);
    expect(ov.mode).toBe('through-plane');
    expect(ov.sliceLines.every((s) => s.isActualIntersection)).toBe(true);

    const sagPlane = getSlicePlane(createStandardGeometry('sagittal', 200, 200), 0);
    sagPlane.origin = [15, 0, 0];
    const line = intersectTwoPlanesClipped(ax, sagPlane);
    expect(line!.a.x).toBeCloseTo(-15, 4);
  });
});

describe('Pure TI Contrast Synthesis', () => {
  it('reproduces T1, T2, CSF nulling at TI=2500, and fat nulling at TI=160 (TI=0 disables IR)', () => {
    const model: TissueModel = {
      dims: [3, 1, 1],
      spacingMm: [1, 1, 1],
      voxelToWorld: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      worldToVoxel: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      rho: new Uint16Array([3600, 3000, 3950]),
      t1Ms: new Uint16Array([231, 700, 3550]),
      t2Ms: new Uint16Array([68, 75, 1750]),
      fatWeight: new Uint8Array([255, 0, 0]),
      fluidWeight: new Uint8Array([0, 0, 255]),
    };

    const t1w = synthesizeVolumeForParams(model, { trMs: 500, teMs: 12, tiMs: 0, etl: 1 });
    expect(t1w.data[0]).toBeGreaterThan(t1w.data[1]);
    expect(t1w.data[1]).toBeGreaterThan(t1w.data[2]);

    const t2w = synthesizeVolumeForParams(model, { trMs: 4500, teMs: 100, tiMs: 0, etl: 12 });
    expect(t2w.data[2]).toBeGreaterThan(t2w.data[1] * 2);

    const flair = synthesizeVolumeForParams(model, { trMs: 9000, teMs: 110, tiMs: 2500, etl: 16 });
    const seLong = synthesizeVolumeForParams(model, { trMs: 9000, teMs: 110, tiMs: 0, etl: 16 });
    expect(flair.data[2]).toBeLessThan(seLong.data[2] * 0.2);

    const stir = synthesizeVolumeForParams(model, { trMs: 4500, teMs: 60, tiMs: 160, etl: 12 });
    const seStir = synthesizeVolumeForParams(model, { trMs: 4500, teMs: 60, tiMs: 0, etl: 12 });
    expect(stir.data[0]).toBeLessThan(seStir.data[0] * 0.1);
  });
});

describe('Reslicer, NEX, ETL & Concat', () => {
  it('reduces empirical noise std by ~2x when increasing NEX from 1 to 4 at halved 82.5 baseline noise', () => {
    expect(BASE_NOISE_SIGMA).toBe(82.5);
    expect(MAX_NOISE_SIGMA).toBe(1400);

    const vol = createTestVolume(200, 200, 9, 2200);
    const geom = { ...createStandardGeometry('axial', 160, 160), numSlices: 1, sliceThickness: 3.5 };
    const p1 = baseParams({ geometry: geom, baseMatrix: 256, nex: 1 });
    const r1 = resliceStack(vol, p1, { seed: 42, disableWrap: true });
    const r4 = resliceStack(vol, baseParams({ geometry: geom, baseMatrix: 256, nex: 4 }), { seed: 42, disableWrap: true });

    const std = (arr: Float32Array) => {
      let sum = 0;
      for (let i = 0; i < arr.length; i++) sum += arr[i];
      const mean = sum / arr.length;
      let v = 0;
      for (let i = 0; i < arr.length; i++) v += (arr[i] - mean) * (arr[i] - mean);
      return Math.sqrt(v / arr.length);
    };
    const expectedSigma1 = 82.5 / computeSequenceKPIs(p1).geomSnr;
    const empStd1 = std(r1.slices[0].data);
    expect(empStd1).toBeGreaterThan(expectedSigma1 * 0.9);
    expect(empStd1).toBeLessThan(expectedSigma1 * 1.1);

    const ratio = empStd1 / std(r4.slices[0].data);
    expect(ratio).toBeGreaterThan(1.8);
    expect(ratio).toBeLessThan(2.2);
  });

  it('scales scan time AND reduces Rel. SNR when increasing ETL', () => {
    const kLowEtl = computeSequenceKPIs(baseParams({ etl: 1, concatenations: 1, nex: 1 }));
    const kMedEtl = computeSequenceKPIs(baseParams({ etl: 8, concatenations: 1, nex: 1 }));
    const kHighEtl = computeSequenceKPIs(baseParams({ etl: 24, concatenations: 1, nex: 1 }));
    const kConcat = computeSequenceKPIs(baseParams({ etl: 8, concatenations: 3, nex: 1 }));
    const kNex = computeSequenceKPIs(baseParams({ etl: 8, concatenations: 1, nex: 4 }));

    expect(kHighEtl.scanTimeSeconds).toBeLessThan(kMedEtl.scanTimeSeconds);
    expect(kHighEtl.snrPercent).toBeLessThan(kMedEtl.snrPercent);
    expect(kMedEtl.snrPercent).toBeLessThan(kLowEtl.snrPercent);
    expect(kConcat.scanTimeSeconds).toBeGreaterThan(kMedEtl.scanTimeSeconds * 2);
    expect(kNex.scanTimeSeconds).toBeGreaterThan(kMedEtl.scanTimeSeconds * 3);
    expect(kNex.snrPercent).toBeGreaterThan(kMedEtl.snrPercent);
  });

  it('wraps out-of-FOV signal along PE axis and shifts 90 deg on Swap', () => {
    const vol = createTestVolume(121, 121, 21);
    for (let kz = 8; kz <= 12; kz++) {
      for (let jj = 23; jj <= 27; jj++) {
        for (let ii = 58; ii <= 62; ii++) {
          vol.data[kz * 121 * 121 + jj * 121 + ii] = 3500;
        }
      }
    }
    const gCol = { ...createStandardGeometry('axial', 50, 50), numSlices: 1, sliceThickness: 2 };
    const wrapped = resliceStack(vol, baseParams({ geometry: gCol, baseMatrix: 128 }), { disableNoise: true });
    const topMid = 25 * wrapped.slices[0].width + 64;
    expect(wrapped.slices[0].data[topMid]).toBeGreaterThan(2000);

    const noWrap = resliceStack(vol, baseParams({ geometry: gCol, baseMatrix: 128, phaseOversampling: 1.0 }), { disableNoise: true });
    expect(noWrap.slices[0].data[topMid]).toBeLessThan(100);

    const swapped = resliceStack(
      vol,
      baseParams({ geometry: { ...gCol, phaseAxis: 'row' }, baseMatrix: 128 }),
      { disableNoise: true }
    );
    expect(swapped.slices[0].data[topMid]).toBeLessThan(100);
  });

  it('scales Scan Time linearly with NEX, SNR with sqrt(NEX), and flags diminishing returns at NEX>=4', () => {
    const k1 = computeSequenceKPIs(baseParams({ etl: 8, concatenations: 1, nex: 1 }));
    const k2 = computeSequenceKPIs(baseParams({ etl: 8, concatenations: 1, nex: 2 }));
    const k3 = computeSequenceKPIs(baseParams({ etl: 8, concatenations: 1, nex: 3 }));
    const k4 = computeSequenceKPIs(baseParams({ etl: 8, concatenations: 1, nex: 4 }));

    expect(k2.scanTimeSeconds).toBeCloseTo(k1.scanTimeSeconds * 2, 6);
    expect(k4.scanTimeSeconds).toBeCloseTo(k1.scanTimeSeconds * 4, 6);
    expect(k4.snrRel / k1.snrRel).toBeCloseTo(2, 6);
    expect(k3.isNexDiminishingReturns).toBe(false);
    expect(k4.isNexDiminishingReturns).toBe(NEX_DIMINISHING_RETURNS <= 4);
  });

  it('steps Phase Oversampling in 10% increments (0%..100%) and scales Scan Time linearly, Rel. SNR by sqrt(1+os), and keeps Voxel Size constant', () => {
    expect(PHASE_OVERSAMPLING_STEPS).toEqual([
      0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.0,
    ]);
    expect(snapPhaseOversampling(0.24)).toBe(0.2);
    expect(snapPhaseOversampling(0.26)).toBe(0.3);
    expect(snapPhaseOversampling(0.7)).toBe(0.7);

    // Even with small matrix (128) and high ETL (32), every 10% step smoothly updates Scan Time & SNR
    const k0 = computeSequenceKPIs(baseParams({ baseMatrix: 128, etl: 32, phaseOversampling: 0 }));
    let prevTime = k0.scanTimeSeconds;
    let prevSnr = k0.snrRel;

    for (const os of PHASE_OVERSAMPLING_STEPS.slice(1)) {
      const k = computeSequenceKPIs(baseParams({ baseMatrix: 128, etl: 32, phaseOversampling: os }));
      expect(k.scanTimeSeconds).toBeCloseTo(k0.scanTimeSeconds * (1 + os), 6);
      expect(k.snrRel).toBeCloseTo(k0.snrRel * Math.sqrt(1 + os), 6);
      expect(k.pixelReadMm).toBeCloseTo(k0.pixelReadMm, 6);
      expect(k.pixelPhaseMm).toBeCloseTo(k0.pixelPhaseMm, 6);
      expect(k.voxelVolumeMm3).toBeCloseTo(k0.voxelVolumeMm3, 6);
      expect(k.scanTimeSeconds).toBeGreaterThan(prevTime);
      expect(k.snrRel).toBeGreaterThan(prevSnr);
      prevTime = k.scanTimeSeconds;
      prevSnr = k.snrRel;
    }
  });

  it('initializes REL SNR to 100% against baseline params and recalculates dynamically on changes', () => {
    const baseline = baseParams({ trMs: 2800, teMs: 95, nex: 2, baseMatrix: 256 });
    const kBase = computeSequenceKPIs(baseline, baseline);
    expect(kBase.snrPercent).toBe(100);
    expect(kBase.snrRel).toBeCloseTo(1, 6);

    const kHigherNex = computeSequenceKPIs({ ...baseline, nex: 8 }, baseline);
    expect(kHigherNex.snrPercent).toBeGreaterThan(190);
    expect(kHigherNex.snrPercent).toBeLessThan(210);

    const kSmallerVoxel = computeSequenceKPIs(
      { ...baseline, baseMatrix: 512 },
      baseline
    );
    expect(kSmallerVoxel.snrPercent).toBeLessThan(100);
  });

  it('renders S-I phase-encoding foldover artifact when oversampling < 70% and clears it at >= 70%', () => {
    const vol = createTestVolume(121, 121, 121, 0);
    // Place bright tissue strictly inside the bottom/inferior edge (z ~ -52..-42 mm within 120 mm FOV)
    for (let kz = 8; kz <= 18; kz++) {
      for (let jj = 50; jj <= 70; jj++) {
        for (let ii = 50; ii <= 70; ii++) {
          vol.data[kz * 121 * 121 + jj * 121 + ii] = 3000;
        }
      }
    }
    // Sagittal slice with phaseAxis = 'col' gives PE = S - I
    const geom = { ...createStandardGeometry('sagittal', 120, 120), numSlices: 1, sliceThickness: 3 };
    expect(getPhaseEncodingDropdownState(geom).current).toBe('S - I');

    const wrap0 = resliceStack(vol, baseParams({ geometry: geom, baseMatrix: 128, phaseOversampling: 0 }), { disableNoise: true });
    const wrap40 = resliceStack(vol, baseParams({ geometry: geom, baseMatrix: 128, phaseOversampling: 0.4 }), { disableNoise: true });
    const wrap70 = resliceStack(vol, baseParams({ geometry: geom, baseMatrix: 128, phaseOversampling: 0.7 }), { disableNoise: true });

    // Top-center pixel (r=12) should receive folded signal from the bright inferior edge at 0% and less at 40%, none at 70%
    const topMid = 12 * wrap0.slices[0].width + 64;
    expect(wrap0.slices[0].data[topMid]).toBeGreaterThan(500);
    expect(wrap40.slices[0].data[topMid]).toBeLessThan(wrap0.slices[0].data[topMid]);
    expect(wrap70.slices[0].data[topMid]).toBeLessThan(50);
  });

  it('projects 1 or 2 oblique 3D Spatial Saturation Bands onto viewports and suppresses signal within saturated slabs', () => {
    const vol = createTestVolume(121, 121, 21, 2800);
    const geom = { ...createStandardGeometry('axial', 120, 120), numSlices: 1, sliceThickness: 3 };
    const angle = (30 * Math.PI) / 180;

    // Band 1: tilted 30 deg in X-Y plane centered at origin (20 mm thick)
    // Band 2: parallel to Y=40 mm (anterior band, 20 mm thick)
    const satBands: SequenceParams['satBands'] = [
      {
        id: 1,
        enabled: true,
        center: [0, 0, 0],
        normal: [Math.cos(angle), Math.sin(angle), 0],
        thicknessMm: 20,
      },
      {
        id: 2,
        enabled: true,
        center: [0, 40, 0],
        normal: [0, 1, 0],
        thicknessMm: 20,
      },
    ];

    const stack = resliceStack(
      vol,
      baseParams({ geometry: geom, baseMatrix: 120, satBands }),
      { disableNoise: true, disableWrap: true }
    );
    const slice = stack.slices[0];

    // Projection onto Axial plane should yield stripe overlays for both bands
    const p1 = projectSatBandOntoViewport(slice.plane, satBands[0]);
    const p2 = projectSatBandOntoViewport(slice.plane, satBands[1]);
    expect(p1?.mode).toBe('stripe');
    expect(p2?.mode).toBe('stripe');

    // Center pixel (world ~ [0, 0, 0]) lies inside Band 1 -> heavily suppressed (~3% of 2800 = ~84)
    const centerVal = slice.data[60 * 120 + 60];
    expect(centerVal).toBeLessThan(200);

    // Anterior pixel at row ~ 20 (since Axial e2=[0,-1,0], row 20 -> world Y = +40 mm) lies inside Band 2 -> suppressed!
    const band2Val = slice.data[20 * 120 + 60];
    expect(band2Val).toBeLessThan(200);

    // Posterior-left pixel well outside both bands (row 100 -> Y = -40, col 20 -> X = +40; dist to Band 1 = |40*0.866 - 40*0.5| = 14.64 > 12, dist to Band 2 = 80 > 12)
    // Pick row 105 (Y = -45), col 15 (X = +45): dist to Band 1 = |45*0.866 - 45*0.5| = 16.47 mm > 12 mm -> unsuppressed (~2800)!
    const clearVal = slice.data[105 * 120 + 15];
    expect(clearVal).toBeGreaterThan(2650);
  });

  it('disables the slice-normal axis in Phase Encoding Direction dropdown for Ax/Sag/Cor', () => {
    const ax = getPhaseEncodingDropdownState(createStandardGeometry('axial', 220, 220));
    expect(ax.options.find((o) => o.label === 'S - I')?.disabled).toBe(true);
    expect(ax.options.find((o) => o.label === 'A - P')?.disabled).toBe(false);
    expect(ax.options.find((o) => o.label === 'R - L')?.disabled).toBe(false);
    expect(ax.current).toBe('A - P');

    const sag = getPhaseEncodingDropdownState(createStandardGeometry('sagittal', 220, 220));
    expect(sag.options.find((o) => o.label === 'R - L')?.disabled).toBe(true);
    expect(sag.options.find((o) => o.label === 'S - I')?.disabled).toBe(false);
    expect(sag.options.find((o) => o.label === 'A - P')?.disabled).toBe(false);

    const cor = getPhaseEncodingDropdownState(createStandardGeometry('coronal', 220, 220));
    expect(cor.options.find((o) => o.label === 'A - P')?.disabled).toBe(true);
    expect(cor.options.find((o) => o.label === 'S - I')?.disabled).toBe(false);
    expect(cor.options.find((o) => o.label === 'R - L')?.disabled).toBe(false);
  });

  it('detects unmodified vs modified sequence parameters accurately', () => {
    const init = baseParams();
    const copy = {
      ...init,
      geometry: {
        ...init.geometry,
        center: [...init.geometry.center] as [number, number, number],
        e1: [...init.geometry.e1] as [number, number, number],
        e2: [...init.geometry.e2] as [number, number, number],
        normal: [...init.geometry.normal] as [number, number, number],
      },
    };
    expect(areSequenceParamsUnchanged(copy, init)).toBe(true);
    expect(areSequenceParamsUnchanged({ ...copy, trMs: copy.trMs + 50 }, init)).toBe(false);
    expect(areSequenceParamsUnchanged({ ...copy, geometry: { ...copy.geometry, fovRead: 260 } }, init)).toBe(false);
  });

  it('builds opposing T1 vs T2 vs STIR contrast from multi-tissue abdomen-like volumes', () => {
    // v0: liver (T1=0.56, T2=0.28), v1: fluid/bladder (T1=0.15, T2=0.94), v2: fat (T1=0.88, T2=0.58, STIR=0.10)
    const mk = (vals: number[]): VolumeData => ({
      ...createTestVolume(3, 1, 1),
      data: Int16Array.from(vals.map((v) => Math.round(v * 4095))),
    });
    const model = buildTissueModelFromVolumes({
      t1: mk([0.56, 0.15, 0.88]),
      t2: mk([0.28, 0.94, 0.58]),
      pd: mk([0.50, 0.71, 0.78]),
      ir: mk([0.29, 0.95, 0.10]),
      irKind: 'STIR',
    });
    const t1Out = synthesizeVolumeForParams(model, { trMs: 500, teMs: 12, tiMs: 0, etl: 1 });
    const t2Out = synthesizeVolumeForParams(model, { trMs: 4500, teMs: 100, tiMs: 0, etl: 12 });
    const stirOut = synthesizeVolumeForParams(model, { trMs: 4500, teMs: 60, tiMs: 160, etl: 12 });
    // On T1: fat & liver > fluid. On T2: fluid >> liver. On STIR: fluid >> fat.
    expect(t1Out.data[0]).toBeGreaterThan(t1Out.data[1]);
    expect(t1Out.data[2]).toBeGreaterThan(t1Out.data[1]);
    expect(t2Out.data[1]).toBeGreaterThan(t2Out.data[0] * 2);
    expect(stirOut.data[1]).toBeGreaterThan(stirOut.data[2] * 3);
  });

  it('enforces multi-slice minimum TR and synchronizes Concat with TR', () => {
    // computeMinTrMs scales up with slices and down with concatenations
    const min20c1 = computeMinTrMs(20, 1, 12, 0, 1);
    const min30c1 = computeMinTrMs(30, 1, 12, 0, 1);
    const min30c2 = computeMinTrMs(30, 2, 12, 0, 1);
    expect(min30c1).toBeGreaterThan(min20c1);
    expect(min30c1).toBe(780); // 30 * (12+14) = 780 ms
    expect(min30c2).toBe(390); // 15 * 26 = 390 ms

    // IR sequences enforce minTrMs >= tiMs + teMs + 30
    const irMin = computeMinTrMs(1, 1, 105, 2300, 16);
    expect(irMin).toBeGreaterThanOrEqual(2300 + 105 + 30);

    // computeRequiredConcatForTr returns smallest concat (1..8) fitting all slices into TR
    expect(computeRequiredConcatForTr(30, 550, 12, 0, 1)).toBe(2);
    expect(computeRequiredConcatForTr(30, 800, 12, 0, 1)).toBe(1);

    // Planning store integration: T1 -> increase Slices raises TR -> increase Concat syncs TR back down
    const st = usePlanningStore.getState();
    st.resetForNewRegion();
    st.setSyncConcatWithTr(true);
    st.applyContrastPreset('T1');
    expect(usePlanningStore.getState().activeParams.trMs).toBe(550);
    expect(usePlanningStore.getState().activeParams.teMs).toBe(12);
    expect(usePlanningStore.getState().activeParams.concatenations).toBe(1);

    usePlanningStore.getState().updateGeometry({ numSlices: 30 });
    expect(usePlanningStore.getState().activeParams.trMs).toBe(780);

    usePlanningStore.getState().updateParams({ concatenations: 2 });
    expect(usePlanningStore.getState().activeParams.trMs).toBe(550);

    // Lowering TR with sync ON bumps Concat automatically
    usePlanningStore.getState().applyContrastPreset('T2');
    expect(usePlanningStore.getState().activeParams.trMs).toBe(2800);
    usePlanningStore.getState().updateParams({ trMs: 600 });
    expect(usePlanningStore.getState().activeParams.concatenations).toBeGreaterThan(1);
    expect(usePlanningStore.getState().activeParams.trMs).toBe(600);

    // PD quick preset uses TE = 12 ms
    usePlanningStore.getState().applyContrastPreset('PD');
    expect(usePlanningStore.getState().activeParams.trMs).toBe(2800);
    expect(usePlanningStore.getState().activeParams.teMs).toBe(12);

    // Quick TI presets (FLAIR, STIR, TI_OFF)
    usePlanningStore.getState().applyContrastPreset('FLAIR');
    expect(usePlanningStore.getState().activeParams.tiMs).toBe(2300);
    usePlanningStore.getState().applyContrastPreset('STIR');
    expect(usePlanningStore.getState().activeParams.tiMs).toBe(165);
    usePlanningStore.getState().applyContrastPreset('TI_OFF');
    expect(usePlanningStore.getState().activeParams.tiMs).toBe(0);
  });
});
