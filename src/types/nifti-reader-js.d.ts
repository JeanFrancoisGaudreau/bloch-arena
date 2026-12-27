declare module 'nifti-reader-js' {
  export interface NIFTIHeader {
    littleEndian: boolean;
    dims: number[];
    pixDims: number[];
    datatypeCode: number;
    numBitsPerVoxel: number;
    scl_slope: number;
    scl_inter: number;
    qform_code: number;
    sform_code: number;
    affine: number[][];
    quatern_b: number;
    quatern_c: number;
    quatern_d: number;
    qoffset_x: number;
    qoffset_y: number;
    qoffset_z: number;
    qfac: number;
    description: string;
    vox_offset: number;
  }

  export const NIFTI1: {
    TYPE_UINT8: number;
    TYPE_INT16: number;
    TYPE_INT32: number;
    TYPE_FLOAT32: number;
    TYPE_FLOAT64: number;
    TYPE_INT8: number;
    TYPE_UINT16: number;
    TYPE_UINT32: number;
  };

  export function isCompressed(data: ArrayBuffer): boolean;
  export function decompress(data: ArrayBuffer): ArrayBuffer;
  export function isNIFTI(data: ArrayBuffer): boolean;
  export function readHeader(data: ArrayBuffer): NIFTIHeader | null;
  export function readImage(header: NIFTIHeader, data: ArrayBuffer): ArrayBuffer;
}
