import type { Mat4, Vec3 } from '../types/mri';

export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

export const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
export const negate = (a: Vec3): Vec3 => [-a[0], -a[1], -a[2]];
export const length = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);

export const normalize = (a: Vec3): Vec3 => {
  const len = length(a);
  if (len < 1e-12) return [1, 0, 0];
  return [a[0] / len, a[1] / len, a[2] / len];
};

export const addScaled = (a: Vec3, b: Vec3, s: number): Vec3 => [
  a[0] + b[0] * s,
  a[1] + b[1] * s,
  a[2] + b[2] * s,
];

/** Rotate vector v around unit axis k by angleRad using Rodrigues' formula. */
export const rodriguesRotate = (v: Vec3, k: Vec3, angleRad: number): Vec3 => {
  const ku = normalize(k);
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  const kv = cross(ku, v);
  const d = dot(ku, v) * (1 - c);
  return [
    v[0] * c + kv[0] * s + ku[0] * d,
    v[1] * c + kv[1] * s + ku[1] * d,
    v[2] * c + kv[2] * s + ku[2] * d,
  ];
};

/** Right-handed Gram-Schmidt orthonormalization of (e1, e2) -> (e1, e2, n=e1 x e2). */
export const orthonormalizeFrame = (
  e1Raw: Vec3,
  e2Raw: Vec3
): { e1: Vec3; e2: Vec3; normal: Vec3 } => {
  const e1 = normalize(e1Raw);
  const proj = dot(e2Raw, e1);
  let e2Orth = sub(e2Raw, scale(e1, proj));
  if (length(e2Orth) < 1e-8) {
    const fallback: Vec3 = Math.abs(e1[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    e2Orth = sub(fallback, scale(e1, dot(fallback, e1)));
  }
  const e2 = normalize(e2Orth);
  const normal = normalize(cross(e1, e2));
  // Recompute e2 strictly from normal x e1 for machine-precision orthogonality
  const e2Exact = normalize(cross(normal, e1));
  return { e1, e2: e2Exact, normal };
};

export const applyMat4Point = (m: Mat4, p: Vec3): Vec3 => [
  m[0] * p[0] + m[1] * p[1] + m[2] * p[2] + m[3],
  m[4] * p[0] + m[5] * p[1] + m[6] * p[2] + m[7],
  m[8] * p[0] + m[9] * p[1] + m[10] * p[2] + m[11],
];

export const applyMat4Dir = (m: Mat4, d: Vec3): Vec3 => [
  m[0] * d[0] + m[1] * d[1] + m[2] * d[2],
  m[4] * d[0] + m[5] * d[1] + m[6] * d[2],
  m[8] * d[0] + m[9] * d[1] + m[10] * d[2],
];

/** Invert a general 4x4 affine matrix (row-major). */
export const invertMat4 = (m: Mat4): Mat4 => {
  const a00 = m[0], a01 = m[1], a02 = m[2], a03 = m[3];
  const a10 = m[4], a11 = m[5], a12 = m[6], a13 = m[7];
  const a20 = m[8], a21 = m[9], a22 = m[10], a23 = m[11];

  const c00 = a11 * a22 - a12 * a21;
  const c01 = a12 * a20 - a10 * a22;
  const c02 = a10 * a21 - a11 * a20;

  const det = a00 * c00 + a01 * c01 + a02 * c02;
  if (Math.abs(det) < 1e-12) {
    throw new Error('Singular 4x4 affine matrix');
  }
  const id = 1 / det;

  const r00 = c00 * id;
  const r01 = (a02 * a21 - a01 * a22) * id;
  const r02 = (a01 * a12 - a02 * a11) * id;
  const r10 = c01 * id;
  const r11 = (a00 * a22 - a02 * a20) * id;
  const r12 = (a02 * a10 - a00 * a12) * id;
  const r20 = c02 * id;
  const r21 = (a01 * a20 - a00 * a21) * id;
  const r22 = (a00 * a11 - a01 * a10) * id;

  const tx = -(r00 * a03 + r01 * a13 + r02 * a23);
  const ty = -(r10 * a03 + r11 * a13 + r12 * a23);
  const tz = -(r20 * a03 + r21 * a13 + r22 * a23);

  return [
    r00, r01, r02, tx,
    r10, r11, r12, ty,
    r20, r21, r22, tz,
    0, 0, 0, 1,
  ];
};
