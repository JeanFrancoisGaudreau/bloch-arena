export type Vec3 = [number, number, number];
/** Row-major 4x4 transformation matrix (length 16) */
export type Mat4 = [
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
  number, number, number, number
];

export type AnatomyId = 'brain' | 'spine' | 'shoulder' | 'knee' | 'abdomen';
export type SpineScoutType = 'cervical' | 'thoracic' | 'lumbar';
export type VolumeId = 'brain' | 'cervical' | 'thoracic' | 'lumbar' | 'shoulder' | 'knee' | 'abdomen';
export type ContrastType = 'T1' | 'T2' | 'PD' | 'FLAIR' | 'STIR';
export type StandardPlane = 'axial' | 'sagittal' | 'coronal';
export type OversamplingOption = 0 | 0.5 | 1.0;
export type PhaseAxis = 'col' | 'row';

export interface RegionManifest {
  id: VolumeId | AnatomyId;
  label: string;
  dims: [number, number, number];
  spacingMm: [number, number, number];
  extentMm: [number, number, number];
  defaultFovMm: number;
  defaultFovReadMm?: number;
  defaultFovPhaseMm?: number;
  contrasts: ContrastType[];
  files: Record<string, string>;
  sizesMb: Record<string, number>;
  defaultWindowLevel: Record<string, { window: number; level: number }>;
  sourceAttribution: string;
}

export interface VolumeData {
  dims: [number, number, number];
  spacingMm: [number, number, number];
  voxelToWorld: Mat4;
  worldToVoxel: Mat4;
  /** Flattened Int16 array, index = i + Nx * (j + Ny * k) */
  data: Int16Array;
  minVal: number;
  maxVal: number;
}

export interface TissueModel {
  dims: [number, number, number];
  spacingMm: [number, number, number];
  voxelToWorld: Mat4;
  worldToVoxel: Mat4;
  /** Relative proton density (0..4095) preserving native anatomical texture */
  rho: Uint16Array;
  /** Effective T1 relaxation time in ms (180..3800) */
  t1Ms: Uint16Array;
  /** Effective T2 relaxation time in ms (20..1850) */
  t2Ms: Uint16Array;
  /** Fat/marrow membership weight (0..255) for FSE J-coupling bright-fat modeling */
  fatWeight: Uint8Array;
  /** Fluid/CSF/synovium membership weight (0..255) */
  fluidWeight: Uint8Array;
}

export interface OrientedPlane3D {
  /** Center of the slice in RAS world mm */
  origin: Vec3;
  /** Unit vector pointing screen-right (+col) in RAS world mm */
  rowDir: Vec3;
  /** Unit vector pointing screen-down (+row) in RAS world mm */
  colDir: Vec3;
  /** Unit right-handed normal (rowDir x colDir) in RAS world mm */
  normal: Vec3;
  /** Physical width along rowDir (mm) */
  widthMm: number;
  /** Physical height along colDir (mm) */
  heightMm: number;
  /** Slice thickness along normal (mm) */
  thicknessMm: number;
}

export interface SliceGeometry {
  /** Center of the entire slice stack in RAS world mm */
  center: Vec3;
  /** Unit display-right axis in RAS world mm */
  e1: Vec3;
  /** Unit display-down axis in RAS world mm */
  e2: Vec3;
  /** Unit right-handed slice progression axis (e1 x e2) */
  normal: Vec3;
  /**
   * 'col': Freq along e1 (left-right), Phase along e2 (top-bottom foldover).
   * 'row': Freq along e2 (top-bottom), Phase along -e1 (left-right foldover).
   */
  phaseAxis: PhaseAxis;
  /** Independent readout FOV (mm) */
  fovRead: number;
  /** Independent phase-encoding FOV (mm) */
  fovPhase: number;
  numSlices: number;
  sliceThickness: number;
  sliceGap: number;
}

export interface SequenceParams {
  trMs: number;
  teMs: number;
  /** Inversion time in ms. 0 = no inversion pulse (SE/FSE). >0 = Inversion Recovery. */
  tiMs: number;
  etl: number;
  concatenations: number;
  geometry: SliceGeometry;
  /** Square base matrix controlling both Read and Phase with the same value (64..512). */
  baseMatrix: number;
  nex: number;
  phaseOversampling: OversamplingOption;
}

export interface SequenceKPIs {
  matrixRead: number;
  matrixPhase: number;
  fovRead: number;
  fovPhase: number;
  pixelReadMm: number;
  pixelPhaseMm: number;
  sliceThicknessMm: number;
  sliceGapMm: number;
  totalCoverageMm: number;
  voxelVolumeMm3: number;
  /** Geometric SNR factor (includes ETL factor, independent of TR/TE/TI weighting) */
  geomSnr: number;
  /** Total relative SNR including TR/TE/TI signal efficiency */
  snrRel: number;
  snrPercent: number;
  isNexDiminishingReturns: boolean;
  scanTimeSeconds: number;
  scanTimeFormatted: string;
  trMs: number;
  teMs: number;
  tiMs: number;
  etl: number;
  concatenations: number;
  minRequiredConcat: number;
  effectiveConcat: number;
  sliceTimeMs: number;
  minTrMs: number;
  slicesPerConcat: number;
  maxSlicesPerTr: number;
}

export interface AcquiredSlice {
  index: number;
  width: number;
  height: number;
  widthMm: number;
  heightMm: number;
  data: Float32Array;
  plane: OrientedPlane3D;
}

export interface AcquiredStack {
  sequenceId: string;
  sequenceName: string;
  anatomy: AnatomyId;
  volumeId?: VolumeId;
  paramsSnapshot: SequenceParams;
  kpis: SequenceKPIs;
  slices: AcquiredSlice[];
  autoWindow: number;
  autoLevel: number;
  acquiredAt: number;
  isScout?: boolean;
  computeMs?: number;
}

export type SequenceStatus = 'planned' | 'acquiring' | 'completed';

export interface ProtocolSequence {
  id: string;
  name: string;
  status: SequenceStatus;
  params: SequenceParams;
  initialParams?: SequenceParams;
  acquiredStackId?: string;
  modifiedSinceAcquire?: boolean;
  progress: number;
  isScout?: boolean;
}

export interface ViewportState {
  id: 0 | 1 | 2;
  label: string;
  accentColor: string;
  sourceStackId: string;
  sliceIndex: number;
  zoom: number;
  panX: number;
  panY: number;
  window: number;
  level: number;
}
