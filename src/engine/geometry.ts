import type { OrientedPlane3D, SaturationBand, SliceGeometry, StandardPlane, Vec3 } from '../types/mri';
import {
  add,
  addScaled,
  cross,
  dot,
  length,
  negate,
  normalize,
  orthonormalizeFrame,
  rodriguesRotate,
  scale,
  sub,
} from './vec3';

export interface EncodingAxes {
  /** Readout / Frequency-encoding unit direction in RAS mm */
  u: Vec3;
  /** Phase-encoding unit direction in RAS mm */
  v: Vec3;
  /** Slice-stack normal (u x v === e1 x e2) */
  n: Vec3;
  /** FOV along readout u (mm) */
  fovU: number;
  /** FOV along phase v (mm) */
  fovV: number;
  /** Physical width along display e1 (mm) */
  widthMm: number;
  /** Physical height along display e2 (mm) */
  heightMm: number;
}

export const getFovPhaseMm = (geom: SliceGeometry): number => geom.fovPhase;

export const getSliceSpacingMm = (geom: SliceGeometry): number =>
  geom.sliceThickness + geom.sliceGap;

export const getTotalSlabThicknessMm = (geom: SliceGeometry): number => {
  if (geom.numSlices <= 0) return 0;
  return geom.numSlices * geom.sliceThickness + Math.max(0, geom.numSlices - 1) * geom.sliceGap;
};

/**
 * Returns (u, v, n) preserving right-handedness (u x v === normal)
 * while keeping the displayed slice orientation (e1, e2) upright.
 */
export const getEncodingAxes = (geom: SliceGeometry): EncodingAxes => {
  const fovU = geom.fovRead;
  const fovV = geom.fovPhase;
  if (geom.phaseAxis === 'col') {
    return {
      u: geom.e1,
      v: geom.e2,
      n: geom.normal,
      fovU,
      fovV,
      widthMm: fovU,
      heightMm: fovV,
    };
  }
  return {
    u: geom.e2,
    v: negate(geom.e1),
    n: geom.normal,
    fovU,
    fovV,
    widthMm: fovV,
    heightMm: fovU,
  };
};

/** Standard clinical radiological plane orientations in RAS+ world mm. */
export const createStandardGeometry = (
  plane: StandardPlane,
  defaultFovReadMm = 230,
  defaultFovPhaseMm?: number
): SliceGeometry => {
  let e1: Vec3;
  let e2: Vec3;
  if (plane === 'axial') {
    // Screen right = L (-X), down = P (-Y), normal = S (+Z)
    e1 = [-1, 0, 0];
    e2 = [0, -1, 0];
  } else if (plane === 'sagittal') {
    // Screen right = P (-Y), down = I (-Z), normal = R (+X)
    e1 = [0, -1, 0];
    e2 = [0, 0, -1];
  } else {
    // Coronal: Screen right = L (-X), down = I (-Z), normal = P (-Y)
    e1 = [-1, 0, 0];
    e2 = [0, 0, -1];
  }
  const frame = orthonormalizeFrame(e1, e2);
  return {
    center: [0, 0, 0],
    e1: frame.e1,
    e2: frame.e2,
    normal: frame.normal,
    phaseAxis: 'col',
    fovRead: defaultFovReadMm,
    fovPhase: defaultFovPhaseMm ?? defaultFovReadMm,
    numSlices: 20,
    sliceThickness: 3.5,
    sliceGap: 0.5,
  };
};

/**
 * Given any slice normal in RAS+ world mm, returns a canonical right-handed
 * radiological basis (e1=screen-right, e2=screen-down, normal=e1 x e2) such that:
 * - Sagittal / oblique-sagittal: top = S, bottom = I, left = A (nose LEFT), right = P.
 * - Coronal / oblique-coronal:   top = S, bottom = I, left = R, right = L.
 * - Axial / oblique-axial:       top = A, bottom = P, left = R, right = L.
 */
export const canonicalRadiologicalBasis = (
  rawNormal: Vec3
): { e1: Vec3; e2: Vec3; normal: Vec3 } => {
  const n = normalize(rawNormal);
  const ax = Math.abs(n[0]);
  const ay = Math.abs(n[1]);
  const az = Math.abs(n[2]);

  let nc: Vec3;
  let refUp: Vec3;
  if (ax >= ay && ax >= az) {
    // Sagittal: normal toward +R
    nc = n[0] >= 0 ? n : negate(n);
    refUp = [0, 0, 1];
  } else if (ay > ax && ay >= az) {
    // Coronal: normal toward -A (P)
    nc = n[1] <= 0 ? n : negate(n);
    refUp = [0, 0, 1];
  } else {
    // Axial: normal toward +S
    nc = n[2] >= 0 ? n : negate(n);
    refUp = [0, 1, 0];
  }

  const proj = dot(refUp, nc);
  const up = normalize(sub(refUp, scale(nc, proj)));
  const e2 = negate(up);
  const e1 = normalize(cross(e2, nc));
  return { e1, e2, normal: nc };
};

export const rotateGeometryAroundAxis = (
  geom: SliceGeometry,
  axisUnit: Vec3,
  angleRad: number
): SliceGeometry => {
  const axis = normalize(axisUnit);
  const isEnFaceRotation = Math.abs(dot(axis, geom.normal)) >= 0.92;

  if (!isEnFaceRotation) {
    // Through-plane rotation (tilting/rotating slice lines in an orthogonal viewport):
    // always snap (e1, e2) to canonical radiological orientation so Sagittal nose points LEFT.
    const nRot = rodriguesRotate(geom.normal, axis, angleRad);
    const frame = canonicalRadiologicalBasis(nRot);
    return {
      ...geom,
      e1: frame.e1,
      e2: frame.e2,
      normal: frame.normal,
    };
  }

  // En-face rotation (in-plane twist of the 2D FOV box on an en-face viewport):
  const e1Rot = rodriguesRotate(geom.e1, axis, angleRad);
  const e2Rot = rodriguesRotate(geom.e2, axis, angleRad);
  const frame = orthonormalizeFrame(e1Rot, e2Rot);
  const canon = canonicalRadiologicalBasis(frame.normal);
  const d2 = dot(frame.e2, canon.e2);
  const flip = d2 < -0.05 || (Math.abs(d2) <= 0.05 && dot(frame.e1, canon.e1) < 0);
  return {
    ...geom,
    e1: flip ? negate(frame.e1) : frame.e1,
    e2: flip ? negate(frame.e2) : frame.e2,
    normal: frame.normal,
  };
};

/**
 * Compute world center and oriented plane for slice k in [0, numSlices - 1].
 * Expands symmetrically around geom.center.
 */
export const getSlicePlane = (geom: SliceGeometry, sliceIndex: number): OrientedPlane3D => {
  const enc = getEncodingAxes(geom);
  const spacing = getSliceSpacingMm(geom);
  const offset = (sliceIndex - (geom.numSlices - 1) * 0.5) * spacing;
  return {
    origin: addScaled(geom.center, geom.normal, offset),
    rowDir: geom.e1,
    colDir: geom.e2,
    normal: geom.normal,
    widthMm: enc.widthMm,
    heightMm: enc.heightMm,
    thicknessMm: geom.sliceThickness,
  };
};

/**
 * Dynamic anatomical orientation string for a unit RAS+ direction vector.
 * Returns primary + secondary oblique labels (e.g. 'R', 'RA', 'LPS').
 */
export const directionToAnatomicalLabel = (dir: Vec3, threshold = 0.25): string => {
  const u = normalize(dir);
  const axes: Array<{ letter: string; mag: number }> = [
    { letter: u[0] >= 0 ? 'R' : 'L', mag: Math.abs(u[0]) },
    { letter: u[1] >= 0 ? 'A' : 'P', mag: Math.abs(u[1]) },
    { letter: u[2] >= 0 ? 'S' : 'I', mag: Math.abs(u[2]) },
  ];
  axes.sort((a, b) => b.mag - a.mag);
  const kept = axes.filter((a) => a.mag >= threshold).map((a) => a.letter);
  return kept.length > 0 ? kept.join('') : axes[0].letter;
};

export type AnatomicalAxisPair = 'A - P' | 'R - L' | 'S - I';

const AXIS_PAIRS: Array<{ label: AnatomicalAxisPair; vec: Vec3 }> = [
  { label: 'A - P', vec: [0, 1, 0] },
  { label: 'R - L', vec: [1, 0, 0] },
  { label: 'S - I', vec: [0, 0, 1] },
];

export interface PhaseEncodingDropdownState {
  current: AnatomicalAxisPair;
  options: Array<{
    label: AnatomicalAxisPair;
    disabled: boolean;
    targetPhaseAxis: 'col' | 'row';
  }>;
}

/**
 * Determine which anatomical phase-encoding directions (A-P, R-L, S-I) are valid
 * vs impossible (parallel to slice-select normal) for the current slice stack geometry.
 */
export const getPhaseEncodingDropdownState = (
  geom: SliceGeometry
): PhaseEncodingDropdownState => {
  const absNx = Math.abs(geom.normal[0]);
  const absNy = Math.abs(geom.normal[1]);
  const absNz = Math.abs(geom.normal[2]);

  let impossibleLabel: AnatomicalAxisPair = 'S - I';
  if (absNx >= absNy && absNx >= absNz) impossibleLabel = 'R - L';
  else if (absNy >= absNx && absNy >= absNz) impossibleLabel = 'A - P';
  else impossibleLabel = 'S - I';

  const validAxes = AXIS_PAIRS.filter((a) => a.label !== impossibleLabel);
  const enc = getEncodingAxes(geom);

  // Assign each valid axis to whichever of col (e2) or row (-e1) aligns most closely with it
  const a0Col = Math.abs(dot(geom.e2, validAxes[0].vec));
  const a0Row = Math.abs(dot(geom.e1, validAxes[0].vec));
  const a1Col = Math.abs(dot(geom.e2, validAxes[1].vec));
  const a1Row = Math.abs(dot(geom.e1, validAxes[1].vec));

  const a0IsCol = a0Col - a0Row >= a1Col - a1Row;
  const targetMap = new Map<AnatomicalAxisPair, 'col' | 'row'>([
    [validAxes[0].label, a0IsCol ? 'col' : 'row'],
    [validAxes[1].label, a0IsCol ? 'row' : 'col'],
  ]);

  let bestLabel: AnatomicalAxisPair = validAxes[0].label;
  let bestAlign = -1;
  for (const ax of validAxes) {
    const al = Math.abs(dot(enc.v, ax.vec));
    if (al > bestAlign) {
      bestAlign = al;
      bestLabel = ax.label;
    }
  }

  return {
    current: bestLabel,
    options: AXIS_PAIRS.map((ax) => ({
      label: ax.label,
      disabled: ax.label === impossibleLabel,
      targetPhaseAxis: targetMap.get(ax.label) ?? 'col',
    })),
  };
};

export interface EdgeLabels {
  left: string;
  right: string;
  top: string;
  bottom: string;
}

export const getPlaneEdgeLabels = (plane: OrientedPlane3D): EdgeLabels => ({
  right: directionToAnatomicalLabel(plane.rowDir),
  left: directionToAnatomicalLabel(negate(plane.rowDir)),
  bottom: directionToAnatomicalLabel(plane.colDir),
  top: directionToAnatomicalLabel(negate(plane.colDir)),
});

export interface Point2D {
  x: number;
  y: number;
}

export interface Segment2D {
  a: Point2D;
  b: Point2D;
}

export const worldToViewport2D = (plane: OrientedPlane3D, p: Vec3): Point2D => {
  const d = sub(p, plane.origin);
  return { x: dot(d, plane.rowDir), y: dot(d, plane.colDir) };
};

export const viewport2DToWorld = (plane: OrientedPlane3D, pt: Point2D): Vec3 =>
  addScaled(addScaled(plane.origin, plane.rowDir, pt.x), plane.colDir, pt.y);

/**
 * Intersect a finite 3D rectangle (center, u, v, halfU, halfV) with a plane (planeOrigin, planeNormal).
 * Returns the 2D intersection segment projected onto `targetPlane`, or null if no intersection.
 */
export const intersectBoundedRectWithPlane = (
  rectCenter: Vec3,
  u: Vec3,
  v: Vec3,
  halfU: number,
  halfV: number,
  targetPlane: OrientedPlane3D
): Segment2D | null => {
  const c0 = addScaled(addScaled(rectCenter, u, -halfU), v, -halfV);
  const c1 = addScaled(addScaled(rectCenter, u, halfU), v, -halfV);
  const c2 = addScaled(addScaled(rectCenter, u, halfU), v, halfV);
  const c3 = addScaled(addScaled(rectCenter, u, -halfU), v, halfV);
  const edges: Array<[Vec3, Vec3]> = [
    [c0, c1],
    [c1, c2],
    [c2, c3],
    [c3, c0],
  ];

  const hits: Vec3[] = [];
  const d = [
    dot(sub(c0, targetPlane.origin), targetPlane.normal),
    dot(sub(c1, targetPlane.origin), targetPlane.normal),
    dot(sub(c2, targetPlane.origin), targetPlane.normal),
    dot(sub(c3, targetPlane.origin), targetPlane.normal),
  ];

  const eps = 1e-6;
  const edgeIndices: Array<[number, number]> = [
    [0, 1],
    [1, 2],
    [2, 3],
    [3, 0],
  ];

  for (let i = 0; i < 4; i++) {
    const [ia, ib] = edgeIndices[i];
    const da = d[ia];
    const db = d[ib];
    const pa = edges[i][0];
    const pb = edges[i][1];

    if (Math.abs(da) <= eps && Math.abs(db) <= eps) {
      hits.push(pa, pb);
    } else if (Math.abs(da) <= eps) {
      hits.push(pa);
    } else if (Math.abs(db) <= eps) {
      hits.push(pb);
    } else if ((da > 0 && db < 0) || (da < 0 && db > 0)) {
      const t = da / (da - db);
      hits.push(add(pa, scale(sub(pb, pa), t)));
    }
  }

  if (hits.length < 2) return null;
  let bestA = hits[0];
  let bestB = hits[1];
  let maxDist = -1;
  for (let i = 0; i < hits.length; i++) {
    for (let j = i + 1; j < hits.length; j++) {
      const dist = length(sub(hits[i], hits[j]));
      if (dist > maxDist) {
        maxDist = dist;
        bestA = hits[i];
        bestB = hits[j];
      }
    }
  }
  if (maxDist < 1e-4) return null;
  return {
    a: worldToViewport2D(targetPlane, bestA),
    b: worldToViewport2D(targetPlane, bestB),
  };
};

export const clipSegmentToBox2D = (
  seg: Segment2D,
  halfW: number,
  halfH: number
): Segment2D | null => {
  let t0 = 0;
  let t1 = 1;
  const dx = seg.b.x - seg.a.x;
  const dy = seg.b.y - seg.a.y;

  const checks: Array<[number, number]> = [
    [-dx, seg.a.x + halfW],
    [dx, halfW - seg.a.x],
    [-dy, seg.a.y + halfH],
    [dy, halfH - seg.a.y],
  ];

  for (const [p, q] of checks) {
    if (Math.abs(p) < 1e-9) {
      if (q < 0) return null;
    } else {
      const r = q / p;
      if (p < 0) {
        if (r > t1) return null;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return null;
        if (r < t1) t1 = r;
      }
    }
  }

  return {
    a: { x: seg.a.x + t0 * dx, y: seg.a.y + t0 * dy },
    b: { x: seg.a.x + t1 * dx, y: seg.a.y + t1 * dy },
  };
};

export const intersectTwoPlanesClipped = (
  targetPlane: OrientedPlane3D,
  otherPlane: OrientedPlane3D
): Segment2D | null => {
  if (Math.abs(dot(targetPlane.normal, otherPlane.normal)) > 0.995) {
    return null;
  }
  const raw = intersectBoundedRectWithPlane(
    otherPlane.origin,
    otherPlane.rowDir,
    otherPlane.colDir,
    otherPlane.widthMm * 0.5,
    otherPlane.heightMm * 0.5,
    targetPlane
  );
  if (!raw) return null;
  return clipSegmentToBox2D(raw, targetPlane.widthMm * 0.55, targetPlane.heightMm * 0.55);
};

export interface ProjectedOverlay {
  mode: 'en-face' | 'through-plane';
  center: Point2D;
  intersectsPlane: boolean;
  boxCorners: [Point2D, Point2D, Point2D, Point2D];
  sliceLines: Array<{ index: number; seg: Segment2D; isActualIntersection: boolean }>;
  slabThicknessBands: Array<{ index: number; corners: [Point2D, Point2D, Point2D, Point2D] }>;
  boxAxisU: Point2D;
  boxAxisV: Point2D;
  boxHalfU: number;
  boxHalfV: number;
  /** True when resizing along boxAxisU edits fovRead; false when it edits fovPhase */
  uAlignWithBoxU: boolean;
  peDir2D: Point2D;
  peProjectionStrength: number;
  oversamplingPolys: Array<[Point2D, Point2D, Point2D, Point2D]>;
  tiltAngleDeg: number;
  planeDistanceFromCenterMm: number;
}

export const projectSequenceOntoViewport = (
  viewportPlane: OrientedPlane3D,
  geom: SliceGeometry,
  oversampling: number = 0
): ProjectedOverlay => {
  const enc = getEncodingAxes(geom);
  const absDot = Math.abs(dot(viewportPlane.normal, geom.normal));
  const center2D = worldToViewport2D(viewportPlane, geom.center);
  const planeDist = dot(sub(viewportPlane.origin, geom.center), geom.normal);
  const totalSlabHalf = getTotalSlabThicknessMm(geom) * 0.5;
  const halfU = enc.fovU * 0.5;
  const halfV = enc.fovV * 0.5;

  const peRaw: Point2D = {
    x: dot(enc.v, viewportPlane.rowDir),
    y: dot(enc.v, viewportPlane.colDir),
  };
  const peLen = Math.hypot(peRaw.x, peRaw.y);
  const peDir2D: Point2D = peLen > 1e-4 ? { x: peRaw.x / peLen, y: peRaw.y / peLen } : { x: 0, y: 1 };

  if (absDot >= 0.985) {
    const cCorners3D: Vec3[] = [
      addScaled(addScaled(geom.center, enc.u, -halfU), enc.v, -halfV),
      addScaled(addScaled(geom.center, enc.u, halfU), enc.v, -halfV),
      addScaled(addScaled(geom.center, enc.u, halfU), enc.v, halfV),
      addScaled(addScaled(geom.center, enc.u, -halfU), enc.v, halfV),
    ];
    const boxCorners = cCorners3D.map((p) => worldToViewport2D(viewportPlane, p)) as [
      Point2D, Point2D, Point2D, Point2D
    ];
    const uRaw: Point2D = { x: dot(enc.u, viewportPlane.rowDir), y: dot(enc.u, viewportPlane.colDir) };
    const uLen = Math.hypot(uRaw.x, uRaw.y) || 1;
    const boxAxisU = { x: uRaw.x / uLen, y: uRaw.y / uLen };
    const boxAxisV = peDir2D;

    const oversamplingPolys: Array<[Point2D, Point2D, Point2D, Point2D]> = [];
    if (oversampling > 0.01) {
      const wing = halfV * oversampling;
      const topWing: Vec3[] = [
        addScaled(addScaled(geom.center, enc.u, -halfU), enc.v, -(halfV + wing)),
        addScaled(addScaled(geom.center, enc.u, halfU), enc.v, -(halfV + wing)),
        addScaled(addScaled(geom.center, enc.u, halfU), enc.v, -halfV),
        addScaled(addScaled(geom.center, enc.u, -halfU), enc.v, -halfV),
      ];
      const botWing: Vec3[] = [
        addScaled(addScaled(geom.center, enc.u, -halfU), enc.v, halfV),
        addScaled(addScaled(geom.center, enc.u, halfU), enc.v, halfV),
        addScaled(addScaled(geom.center, enc.u, halfU), enc.v, halfV + wing),
        addScaled(addScaled(geom.center, enc.u, -halfU), enc.v, halfV + wing),
      ];
      oversamplingPolys.push(
        topWing.map((p) => worldToViewport2D(viewportPlane, p)) as [Point2D, Point2D, Point2D, Point2D],
        botWing.map((p) => worldToViewport2D(viewportPlane, p)) as [Point2D, Point2D, Point2D, Point2D]
      );
    }

    const tiltAngleDeg = (Math.atan2(boxAxisU.y, boxAxisU.x) * 180) / Math.PI;
    return {
      mode: 'en-face',
      center: center2D,
      intersectsPlane: Math.abs(planeDist) <= totalSlabHalf + Math.max(viewportPlane.thicknessMm * 0.5, 1.5),
      boxCorners,
      sliceLines: [],
      slabThicknessBands: [],
      boxAxisU,
      boxAxisV,
      boxHalfU: halfU,
      boxHalfV: halfV,
      uAlignWithBoxU: true,
      peDir2D,
      peProjectionStrength: peLen,
      oversamplingPolys,
      tiltAngleDeg,
      planeDistanceFromCenterMm: planeDist,
    };
  }

  const lineDir3D = normalize(cross(viewportPlane.normal, geom.normal));
  const axisU2DRaw: Point2D = {
    x: dot(lineDir3D, viewportPlane.rowDir),
    y: dot(lineDir3D, viewportPlane.colDir),
  };
  const axisULen = Math.hypot(axisU2DRaw.x, axisU2DRaw.y) || 1;
  const boxAxisU: Point2D = { x: axisU2DRaw.x / axisULen, y: axisU2DRaw.y / axisULen };
  const nProj2D: Point2D = {
    x: dot(geom.normal, viewportPlane.rowDir),
    y: dot(geom.normal, viewportPlane.colDir),
  };
  const nPerp: Point2D = { x: -boxAxisU.y, y: boxAxisU.x };
  const signV = nProj2D.x * nPerp.x + nProj2D.y * nPerp.y >= 0 ? 1 : -1;
  const boxAxisV: Point2D = { x: nPerp.x * signV, y: nPerp.y * signV };
  const sinTilt = Math.max(0.15, Math.sqrt(Math.max(0, 1 - absDot * absDot)));

  const dirInU = Math.abs(dot(lineDir3D, enc.u));
  const dirInV = Math.abs(dot(lineDir3D, enc.v));
  const uAlignWithBoxU = dirInU >= dirInV;

  const maxSpanHalf = (() => {
    const tu = dirInU > 1e-6 ? halfU / dirInU : Infinity;
    const tv = dirInV > 1e-6 ? halfV / dirInV : Infinity;
    return Math.min(tu, tv, Math.hypot(halfU, halfV));
  })();

  const spacing = getSliceSpacingMm(geom);
  const sliceLines: ProjectedOverlay['sliceLines'] = [];
  const slabThicknessBands: ProjectedOverlay['slabThicknessBands'] = [];
  let anyActual = false;

  let minUProj = Infinity;
  let maxUProj = -Infinity;
  let minVProj = Infinity;
  let maxVProj = -Infinity;

  const projectLocal = (pt: Point2D): { u: number; v: number } => {
    const dx = pt.x - center2D.x;
    const dy = pt.y - center2D.y;
    return {
      u: dx * boxAxisU.x + dy * boxAxisU.y,
      v: dx * boxAxisV.x + dy * boxAxisV.y,
    };
  };

  for (let k = 0; k < geom.numSlices; k++) {
    const offset = (k - (geom.numSlices - 1) * 0.5) * spacing;
    const sliceCenter = addScaled(geom.center, geom.normal, offset);
    const seg = intersectBoundedRectWithPlane(
      sliceCenter,
      enc.u,
      enc.v,
      halfU,
      halfV,
      viewportPlane
    );
    if (seg) {
      anyActual = true;
      sliceLines.push({ index: k, seg, isActualIntersection: true });
      const la = projectLocal(seg.a);
      const lb = projectLocal(seg.b);
      minUProj = Math.min(minUProj, la.u, lb.u);
      maxUProj = Math.max(maxUProj, la.u, lb.u);
      minVProj = Math.min(minVProj, la.v, lb.v);
      maxVProj = Math.max(maxVProj, la.v, lb.v);

      const thickHalfProj = (geom.sliceThickness * 0.5) / sinTilt;
      slabThicknessBands.push({
        index: k,
        corners: [
          { x: seg.a.x - boxAxisV.x * thickHalfProj, y: seg.a.y - boxAxisV.y * thickHalfProj },
          { x: seg.b.x - boxAxisV.x * thickHalfProj, y: seg.b.y - boxAxisV.y * thickHalfProj },
          { x: seg.b.x + boxAxisV.x * thickHalfProj, y: seg.b.y + boxAxisV.y * thickHalfProj },
          { x: seg.a.x + boxAxisV.x * thickHalfProj, y: seg.a.y + boxAxisV.y * thickHalfProj },
        ],
      });
    } else {
      const vOff = offset / sinTilt;
      const midPt: Point2D = {
        x: center2D.x + boxAxisV.x * vOff,
        y: center2D.y + boxAxisV.y * vOff,
      };
      sliceLines.push({
        index: k,
        isActualIntersection: false,
        seg: {
          a: { x: midPt.x - boxAxisU.x * maxSpanHalf, y: midPt.y - boxAxisU.y * maxSpanHalf },
          b: { x: midPt.x + boxAxisU.x * maxSpanHalf, y: midPt.y + boxAxisU.y * maxSpanHalf },
        },
      });
    }
  }

  const boxHalfU = anyActual ? Math.max(12, (maxUProj - minUProj) * 0.5) : maxSpanHalf;
  const centerShiftU = anyActual ? (minUProj + maxUProj) * 0.5 : 0;
  const slabProjHalf = totalSlabHalf / sinTilt;
  const boxHalfV = Math.max(geom.sliceThickness * 0.5, slabProjHalf);

  const boxCenter: Point2D = {
    x: center2D.x + boxAxisU.x * centerShiftU,
    y: center2D.y + boxAxisU.y * centerShiftU,
  };

  const makeCorner = (su: number, sv: number): Point2D => ({
    x: boxCenter.x + boxAxisU.x * su + boxAxisV.x * sv,
    y: boxCenter.y + boxAxisU.y * su + boxAxisV.y * sv,
  });

  const boxCorners: [Point2D, Point2D, Point2D, Point2D] = [
    makeCorner(-boxHalfU, -boxHalfV),
    makeCorner(boxHalfU, -boxHalfV),
    makeCorner(boxHalfU, boxHalfV),
    makeCorner(-boxHalfU, boxHalfV),
  ];

  const oversamplingPolys: Array<[Point2D, Point2D, Point2D, Point2D]> = [];
  if (oversampling > 0.01 && Math.abs(dot(lineDir3D, enc.v)) > 0.35) {
    const wing = boxHalfU * oversampling;
    oversamplingPolys.push(
      [
        makeCorner(-(boxHalfU + wing), -boxHalfV),
        makeCorner(-boxHalfU, -boxHalfV),
        makeCorner(-boxHalfU, boxHalfV),
        makeCorner(-(boxHalfU + wing), boxHalfV),
      ],
      [
        makeCorner(boxHalfU, -boxHalfV),
        makeCorner(boxHalfU + wing, -boxHalfV),
        makeCorner(boxHalfU + wing, boxHalfV),
        makeCorner(boxHalfU, boxHalfV),
      ]
    );
  }

  const tiltAngleDeg = (Math.atan2(boxAxisU.y, boxAxisU.x) * 180) / Math.PI;
  return {
    mode: 'through-plane',
    center: boxCenter,
    intersectsPlane: anyActual,
    boxCorners,
    sliceLines,
    slabThicknessBands,
    boxAxisU,
    boxAxisV,
    boxHalfU,
    boxHalfV,
    uAlignWithBoxU,
    peDir2D,
    peProjectionStrength: peLen,
    oversamplingPolys,
    tiltAngleDeg,
    planeDistanceFromCenterMm: planeDist,
  };
};

export interface ProjectedSatBand {
  id: 1 | 2;
  mode: 'stripe' | 'in-slab';
  corners: [Point2D, Point2D, Point2D, Point2D];
  borderA: Segment2D;
  borderB: Segment2D;
  handle: Point2D;
  rotHandles: [Point2D, Point2D];
  tangent2D: Point2D;
  normal2D: Point2D;
  halfWidth2D: number;
}

/**
 * Project a 3D infinite planar spatial saturation band onto a 2D planning viewport plane.
 */
export const projectSatBandOntoViewport = (
  viewportPlane: OrientedPlane3D,
  band: SaturationBand
): ProjectedSatBand | null => {
  if (!band.enabled) return null;
  const n = normalize(band.normal);
  const nx = dot(n, viewportPlane.rowDir);
  const ny = dot(n, viewportPlane.colDir);
  const s = Math.hypot(nx, ny);
  const d0 = dot(sub(band.center, viewportPlane.origin), n);

  if (s < 0.14) {
    if (Math.abs(d0) > band.thicknessMm * 0.5) return null;
    const hw = viewportPlane.widthMm * 0.5;
    const hh = viewportPlane.heightMm * 0.5;
    return {
      id: band.id,
      mode: 'in-slab',
      corners: [
        { x: -hw, y: -hh },
        { x: hw, y: -hh },
        { x: hw, y: hh },
        { x: -hw, y: hh },
      ],
      borderA: { a: { x: -hw, y: -hh }, b: { x: hw, y: -hh } },
      borderB: { a: { x: -hw, y: hh }, b: { x: hw, y: hh } },
      handle: { x: 0, y: 0 },
      rotHandles: [
        { x: -25, y: 0 },
        { x: 25, y: 0 },
      ],
      tangent2D: { x: 1, y: 0 },
      normal2D: { x: 0, y: 1 },
      halfWidth2D: hh,
    };
  }

  const m: Point2D = { x: nx / s, y: ny / s };
  const t: Point2D = { x: -m.y, y: m.x };
  const un = d0 / s;

  const c2D = worldToViewport2D(viewportPlane, band.center);
  const rawUt = c2D.x * t.x + c2D.y * t.y;
  const maxHandleUt = Math.min(viewportPlane.widthMm, viewportPlane.heightMm) * 0.34;
  const ut = Math.max(-maxHandleUt, Math.min(maxHandleUt, rawUt));

  const handle: Point2D = {
    x: m.x * un + t.x * ut,
    y: m.y * un + t.y * ut,
  };

  const halfW = (band.thicknessMm * 0.5) / s;
  const span = Math.max(viewportPlane.widthMm, viewportPlane.heightMm) * 1.25;

  const mk = (st: number, sm: number): Point2D => ({
    x: handle.x + t.x * st + m.x * sm,
    y: handle.y + t.y * st + m.y * sm,
  });

  const c0 = mk(-span, -halfW);
  const c1 = mk(span, -halfW);
  const c2 = mk(span, halfW);
  const c3 = mk(-span, halfW);

  const rotDist = Math.max(
    24,
    Math.min(58, Math.min(viewportPlane.widthMm, viewportPlane.heightMm) * 0.24)
  );

  return {
    id: band.id,
    mode: 'stripe',
    corners: [c0, c1, c2, c3],
    borderA: { a: c0, b: c1 },
    borderB: { a: c3, b: c2 },
    handle,
    rotHandles: [mk(-rotDist, 0), mk(rotDist, 0)],
    tangent2D: t,
    normal2D: m,
    halfWidth2D: halfW,
  };
};
