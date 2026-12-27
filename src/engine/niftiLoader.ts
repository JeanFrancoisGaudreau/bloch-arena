import * as nifti from 'nifti-reader-js';
import pako from 'pako';
import type { Mat4, VolumeData } from '../types/mri';
import { invertMat4 } from './vec3';

const flattenAffine = (a: number[][]): Mat4 => [
  a[0][0], a[0][1], a[0][2], a[0][3],
  a[1][0], a[1][1], a[1][2], a[1][3],
  a[2][0], a[2][1], a[2][2], a[2][3],
  0, 0, 0, 1,
];

/**
 * Parse a .nii or .nii.gz ArrayBuffer into a standardized VolumeData object
 * backed by Int16Array and RAS+ worldToVoxel transform.
 */
export const parseNiftiGzBuffer = (rawBuffer: ArrayBuffer): VolumeData => {
  let buf: ArrayBuffer = rawBuffer;
  if (nifti.isCompressed(buf)) {
    const inflated = pako.ungzip(new Uint8Array(buf));
    buf = inflated.buffer.slice(inflated.byteOffset, inflated.byteOffset + inflated.byteLength);
  }
  if (!nifti.isNIFTI(buf)) {
    throw new Error('Buffer is not a valid NIfTI-1 file');
  }

  const header = nifti.readHeader(buf);
  if (!header) {
    throw new Error('Failed to parse NIfTI header');
  }

  const nx = header.dims[1];
  const ny = header.dims[2];
  const nz = header.dims[3];
  const totalVoxels = nx * ny * nz;
  const imgBuf = nifti.readImage(header, buf);
  const view = new DataView(imgBuf);
  const le = header.littleEndian;
  const slope = header.scl_slope && Number.isFinite(header.scl_slope) && header.scl_slope !== 0 ? header.scl_slope : 1;
  const inter = header.scl_inter && Number.isFinite(header.scl_inter) ? header.scl_inter : 0;

  const data = new Int16Array(totalVoxels);
  let minVal = Infinity;
  let maxVal = -Infinity;

  const code = header.datatypeCode;
  if (code === nifti.NIFTI1.TYPE_INT16 && slope === 1 && inter === 0 && le) {
    const fast = new Int16Array(imgBuf, 0, totalVoxels);
    data.set(fast);
    for (let i = 0; i < totalVoxels; i++) {
      const v = data[i];
      if (v < minVal) minVal = v;
      if (v > maxVal) maxVal = v;
    }
  } else {
    for (let i = 0; i < totalVoxels; i++) {
      let raw = 0;
      switch (code) {
        case nifti.NIFTI1.TYPE_UINT8:
          raw = view.getUint8(i);
          break;
        case nifti.NIFTI1.TYPE_INT8:
          raw = view.getInt8(i);
          break;
        case nifti.NIFTI1.TYPE_INT16:
          raw = view.getInt16(i * 2, le);
          break;
        case nifti.NIFTI1.TYPE_UINT16:
          raw = view.getUint16(i * 2, le);
          break;
        case nifti.NIFTI1.TYPE_INT32:
          raw = view.getInt32(i * 4, le);
          break;
        case nifti.NIFTI1.TYPE_UINT32:
          raw = view.getUint32(i * 4, le);
          break;
        case nifti.NIFTI1.TYPE_FLOAT32:
          raw = view.getFloat32(i * 4, le);
          break;
        case nifti.NIFTI1.TYPE_FLOAT64:
          raw = view.getFloat64(i * 8, le);
          break;
        default:
          raw = view.getInt16(i * 2, le);
      }
      const val = Math.max(-32768, Math.min(32767, Math.round(raw * slope + inter)));
      data[i] = val;
      if (val < minVal) minVal = val;
      if (val > maxVal) maxVal = val;
    }
  }

  // Extract voxelToWorld affine (prefer sform if valid)
  let voxelToWorld: Mat4;
  if (header.affine && header.affine.length === 4) {
    voxelToWorld = flattenAffine(header.affine);
  } else {
    const sx = Math.abs(header.pixDims[1] || 1);
    const sy = Math.abs(header.pixDims[2] || 1);
    const sz = Math.abs(header.pixDims[3] || 1);
    voxelToWorld = [
      sx, 0, 0, -sx * (nx - 1) * 0.5,
      0, sy, 0, -sy * (ny - 1) * 0.5,
      0, 0, sz, -sz * (nz - 1) * 0.5,
      0, 0, 0, 1,
    ];
  }

  const worldToVoxel = invertMat4(voxelToWorld);
  const spacingMm: [number, number, number] = [
    Math.hypot(voxelToWorld[0], voxelToWorld[4], voxelToWorld[8]),
    Math.hypot(voxelToWorld[1], voxelToWorld[5], voxelToWorld[9]),
    Math.hypot(voxelToWorld[2], voxelToWorld[6], voxelToWorld[10]),
  ];

  return {
    dims: [nx, ny, nz],
    spacingMm,
    voxelToWorld,
    worldToVoxel,
    data,
    minVal: Number.isFinite(minVal) ? minVal : 0,
    maxVal: Number.isFinite(maxVal) ? maxVal : 4095,
  };
};
