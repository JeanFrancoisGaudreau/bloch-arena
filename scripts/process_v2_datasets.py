#!/usr/bin/env python3
"""
process_v2_datasets.py
Standardizes upgraded real clinical 3D MRI volumes for:
  - Spine (OpenNeuro ds005616 sub-amuAM: full Cervical + Thoracic + Lumbar + Sacrum!)
  - Knee (KneeBones3Dify Zenodo 10534328: 286-slice 0.352mm isotropic 3D SST2, 0 deg straight, uncropped!)
  - Abdomen (TotalSegmentator MRI v200: mid-lungs through full pelvis/hips/bladder!)
Keeps verified Brain volumes untouched.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Dict, List, Tuple

import nibabel as nib
import numpy as np
import pydicom
from PIL import Image, ImageDraw, ImageFont
from scipy.ndimage import (
    affine_transform,
    binary_closing,
    binary_dilation,
    binary_erosion,
    binary_fill_holes,
    gaussian_filter,
    gaussian_gradient_magnitude,
)

ROOT_DIR = Path(__file__).resolve().parent.parent
CACHE_DIR = Path(__file__).resolve().parent / ".cache"
OUT_DIR = ROOT_DIR / "public" / "volumes"
PREVIEW_DIR = Path(__file__).resolve().parent / "verify_previews"


def sigmoid(x: np.ndarray) -> np.ndarray:
    return (1.0 / (1.0 + np.exp(-np.clip(x, -20.0, 20.0)))).astype(np.float32)


def norm_01(arr: np.ndarray, lo_p: float = 0.5, hi_p: float = 99.5, fg_only: bool = True) -> np.ndarray:
    vals = arr[arr > 1e-4] if fg_only else arr.ravel()
    if vals.size < 100:
        return np.zeros_like(arr, dtype=np.float32)
    lo = float(np.percentile(vals, lo_p))
    hi = float(np.percentile(vals, hi_p))
    if hi <= lo + 1e-6:
        return np.zeros_like(arr, dtype=np.float32)
    return np.clip((arr - lo) / (hi - lo), 0.0, 1.0).astype(np.float32)


def compute_fg(ref_norm: np.ndarray, thresh: float = 0.04) -> np.ndarray:
    mask = ref_norm > thresh
    mask = binary_closing(mask, iterations=2)
    mask = binary_fill_holes(mask)
    mask = binary_dilation(mask, iterations=1)
    soft = gaussian_filter(mask.astype(np.float32), sigma=0.8)
    return np.clip(soft * 1.4, 0.0, 1.0).astype(np.float32)


def world_grid_rect(
    w_min: np.ndarray,
    w_max: np.ndarray,
    target_spacing: float,
    max_dims: Tuple[int, int, int],
) -> Tuple[Tuple[int, int, int], float, np.ndarray]:
    ext = w_max - w_min
    sp = target_spacing
    dims = np.ceil(ext / sp).astype(int) + 1
    while any(int(dims[i]) > max_dims[i] for i in range(3)):
        sp *= 1.05
        dims = np.ceil(ext / sp).astype(int) + 1
    center = 0.5 * (w_min + w_max)
    aff = np.eye(4, dtype=np.float64)
    aff[0, 0] = sp
    aff[1, 1] = sp
    aff[2, 2] = sp
    aff[:3, 3] = center - sp * (dims - 1) * 0.5
    return (int(dims[0]), int(dims[1]), int(dims[2])), float(sp), aff


def resample_to_grid(src_img, out_shape: Tuple[int, int, int], out_aff: np.ndarray) -> np.ndarray:
    src_data = np.nan_to_num(np.asarray(src_img.get_fdata(dtype=np.float32), dtype=np.float32))
    mat = np.linalg.inv(src_img.affine) @ out_aff
    out = affine_transform(
        src_data,
        matrix=mat[:3, :3],
        offset=mat[:3, 3],
        output_shape=out_shape,
        order=1,
        mode="constant",
        cval=0.0,
        prefilter=False,
    )
    return np.clip(out.astype(np.float32), 0.0, None)


def scale_to_i16(arr: np.ndarray) -> Tuple[np.ndarray, int, int]:
    clean = np.nan_to_num(arr, nan=0.0, posinf=0.0, neginf=0.0)
    nz = clean[clean > 1e-4]
    if nz.size < 100:
        return np.zeros(clean.shape, dtype=np.int16), 2000, 1000
    lo = float(np.percentile(clean, 0.5))
    hi = float(np.percentile(clean, 99.5))
    if hi <= lo + 1e-6:
        hi = float(clean.max())
        lo = float(clean.min())
    out = np.rint(np.clip((clean - lo) / max(hi - lo, 1e-6), 0.0, 1.0) * 4095.0).astype(np.int16)
    nz_out = out[out > 80]
    if nz_out.size > 100:
        p5 = float(np.percentile(nz_out, 5))
        p99 = float(np.percentile(nz_out, 98.5))
        return out, max(400, int(round(p99 - p5 * 0.5))), max(200, int(round((p99 + p5 * 0.3) * 0.5)))
    return out, 3200, 1600


def save_vol(vol_i16: np.ndarray, sp: float, path: Path) -> float:
    aff = np.eye(4, dtype=np.float64)
    aff[0, 0] = sp
    aff[1, 1] = sp
    aff[2, 2] = sp
    aff[:3, 3] = [-sp * (vol_i16.shape[0] - 1) * 0.5, -sp * (vol_i16.shape[1] - 1) * 0.5, -sp * (vol_i16.shape[2] - 1) * 0.5]
    hdr = nib.Nifti1Header()
    hdr.set_data_dtype(np.int16)
    hdr["scl_slope"] = 1.0
    hdr["scl_inter"] = 0.0
    img = nib.Nifti1Image(vol_i16, aff, header=hdr)
    img.set_sform(aff, code=1)
    img.set_qform(aff, code=1)
    nib.save(img, str(path))
    return path.stat().st_size / 1e6


def save_verify_png(region: str, vols: Dict[str, np.ndarray], sp: float, labels: List[str]) -> Path:
    rows, cols = len(labels), 3
    cw, ch, pad, hh = 280, 300, 10, 26
    canvas = Image.new("RGB", (cols * (cw + pad) + pad, rows * (ch + hh + pad) + pad), (11, 15, 23))
    draw = ImageDraw.Draw(canvas)
    font = ImageFont.load_default()

    def mk(arr2d: np.ndarray) -> Image.Image:
        hi = float(np.percentile(arr2d, 99.3)) if arr2d.max() > 0 else 4095.0
        lo = float(np.percentile(arr2d, 0.5))
        u8 = (np.clip((arr2d - lo) / max(hi - lo, 1.0), 0.0, 1.0) * 255.0).astype(np.uint8)
        im = Image.fromarray(u8, mode="L").convert("RGB")
        w, h = im.size
        s = min(cw / max(w, 1), ch / max(h, 1))
        nw, nh = max(1, int(round(w * s))), max(1, int(round(h * s)))
        im = im.resize((nw, nh), Image.Resampling.BILINEAR)
        bg = Image.new("RGB", (cw, ch), (0, 0, 0))
        bg.paste(im, ((cw - nw) // 2, (ch - nh) // 2))
        return bg

    for r, c in enumerate(labels):
        vol = vols[c]
        nx, ny, nz = vol.shape
        sag = vol[nx // 2, ::-1, ::-1].T
        cor = vol[::-1, ny // 2, ::-1].T
        axi = vol[::-1, ::-1, nz // 2].T
        for col, (pn, sl) in enumerate([("Mid-Sag (A->P, S->I)", sag), ("Mid-Cor (R->L, S->I)", cor), ("Mid-Ax (R->L, A->P)", axi)]):
            x0 = pad + col * (cw + pad)
            y0 = pad + r * (ch + hh + pad)
            draw.text((x0 + 4, y0 + 6), f"{region.upper()} | {c} | {pn}", fill=(245, 190, 80), font=font)
            canvas.paste(mk(sl), (x0, y0 + hh))
    out = PREVIEW_DIR / f"{region}_verify.png"
    canvas.save(out)
    print(f"  [preview] {out}")
    return out


def finalize(
    region: str,
    label: str,
    raw_vols: Dict[str, np.ndarray],
    sp: float,
    contrasts: List[str],
    source_attribution: str,
    default_fov_mm: int,
    stations: list | None = None,
) -> dict:
    rdir = OUT_DIR / region
    rdir.mkdir(parents=True, exist_ok=True)
    files_map, wl_map, i16_vols, sizes_mb = {}, {}, {}, {}
    dims = None
    for c in contrasts:
        vi16, w, l = scale_to_i16(raw_vols[c])
        dims = [int(x) for x in vi16.shape]
        fn = f"{c.lower()}.nii.gz"
        mb = save_vol(vi16, sp, rdir / fn)
        files_map[c] = f"/volumes/{region}/{fn}"
        wl_map[c] = {"window": w, "level": l}
        i16_vols[c] = vi16
        sizes_mb[c] = round(mb, 2)
        print(f"  [saved] {region}/{fn} ({mb:.2f} MB, dims={dims}, sp={sp:.2f} mm)")

    save_verify_png(region, i16_vols, sp, contrasts)
    manifest = {
        "id": region,
        "label": label,
        "dims": dims,
        "spacingMm": [round(sp, 4)] * 3,
        "extentMm": [round(dims[i] * sp, 2) for i in range(3)],
        "defaultFovMm": default_fov_mm,
        "contrasts": contrasts,
        "files": files_map,
        "sizesMb": sizes_mb,
        "defaultWindowLevel": wl_map,
        "sourceAttribution": source_attribution,
    }
    if stations:
        manifest["stations"] = stations
    (rdir / "manifest.json").write_text(json.dumps(manifest, indent=2))
    return manifest


def process_spine_v2() -> dict:
    print("\n=== PROCESS SPINE V2 (OpenNeuro ds005616 Whole-Spine C-T-L) ===")
    sdir = CACHE_DIR / "spine_v2"
    t1_img = nib.as_closest_canonical(nib.load(str(sdir / "sub-amuAM_T1w.nii.gz")))
    t2_img = nib.as_closest_canonical(nib.load(str(sdir / "sub-amuAM_T2w.nii.gz")))

    # Compute world bbox of T1w (full head-to-sacrum: 175 x 266 x 664 mm)
    aff1 = t1_img.affine
    sh1 = t1_img.shape
    c1 = np.array([[i*(sh1[0]-1), j*(sh1[1]-1), k*(sh1[2]-1), 1] for i in (0,1) for j in (0,1) for k in (0,1)], dtype=float).T
    cw1 = aff1 @ c1
    w_min = cw1[:3].min(axis=1)
    w_max = cw1[:3].max(axis=1)
    # Trim excess air right above vertex / below sacrum slightly while keeping C1-S1 + brainstem
    print(f"  T1w world bbox: min={np.round(w_min,1)}, max={np.round(w_max,1)}, ext={np.round(w_max-w_min,1)}")

    # Allow tall Z grid (120 x 175 x 380 at ~1.75mm isotropic -> ~5-8 MB per file, crisp C/T/L!)
    shape, sp, grid_aff = world_grid_rect(w_min, w_max, target_spacing=1.65, max_dims=(136, 180, 410))
    print(f"  target grid: {shape}, sp={sp:.2f} mm, extent={np.round(np.array(shape)*sp,1)}")

    t1_raw = resample_to_grid(t1_img, shape, grid_aff)
    t2_raw = resample_to_grid(t2_img, shape, grid_aff)
    t1 = norm_01(t1_raw)
    t2 = norm_01(t2_raw)
    fg = compute_fg(np.maximum(t1, t2), thresh=0.04)

    # Native T2w is a 58mm central sagittal slab (contains entire cord/canal/discs!).
    # Smoothly feather T2w with derived T2 outside the 58mm slab so axial slices have zero hard seams.
    t2_mask = binary_erosion(t2_raw > 1e-3, iterations=2).astype(np.float32)
    t2_blend = np.clip(gaussian_filter(t2_mask, sigma=3.5), 0.0, 1.0)
    # Soft T2 fallback outside midline 58mm slab (for shoulders/ribcage lateral flanks)
    t2_fb = norm_01(np.power(t1, 0.85) * 0.72) * fg
    t2_full = norm_01(t2 * t2_blend + t2_fb * (1.0 - t2_blend)) * fg
    t1 *= fg

    # PD: high-SNR balanced blend
    pd = norm_01(0.52 * t1 + 0.56 * t2_full) * fg
    # STIR: suppress fat (bright T1) while keeping CSF/cord/discs gleaming bright
    fat_prob = sigmoid((t1 - 0.56) * 10.0) * sigmoid((0.62 - (t2_full - t1)) * 5.0)
    fluid_prob = sigmoid((t2_full - 0.50) * 9.0) * sigmoid((0.52 - t1) * 7.0)
    stir = norm_01((0.75 * t2_full + 0.55 * fluid_prob) * (1.0 - 0.78 * fat_prob)) * fg

    ext_z = shape[2] * sp
    # Define clinical spine stations relative to volume center Z=0 (+Z = Superior)
    stations = [
        {"id": "full", "label": "C-T-L", "centerZMm": 0, "extentZMm": round(ext_z, 1), "defaultFovReadMm": 260, "defaultFovPhaseMm": round(ext_z, 0)},
        {"id": "cervical", "label": "C-Sp", "centerZMm": round(ext_z * 0.24, 1), "extentZMm": 220, "defaultFovReadMm": 220, "defaultFovPhaseMm": 220},
        {"id": "thoracic", "label": "T-Sp", "centerZMm": round(-ext_z * 0.04, 1), "extentZMm": 320, "defaultFovReadMm": 240, "defaultFovPhaseMm": 320},
        {"id": "lumbar", "label": "L-Sp", "centerZMm": round(-ext_z * 0.31, 1), "extentZMm": 260, "defaultFovReadMm": 240, "defaultFovPhaseMm": 260},
    ]

    return finalize(
        region="spine",
        label="Whole Spine (C-T-L)",
        raw_vols={"T1": t1, "T2": t2_full, "PD": pd, "STIR": stir},
        sp=sp,
        contrasts=["T1", "T2", "PD", "STIR"],
        source_attribution="OpenNeuro ds005616 Whole-Spine Anatomical MRI (sub-amuAM, paired T1w + T2w covering Cervical, Thoracic & Lumbar)",
        default_fov_mm=240,
        stations=stations,
    )


def process_knee_v2() -> dict:
    print("\n=== PROCESS KNEE V2 (KneeBones3Dify 286-slice 0.352mm isotropic 3D SST2 DICOM) ===")
    dcm_dir = CACHE_DIR / "knee_v2" / "dcm"
    dcms = sorted(dcm_dir.glob("*.dcm"))
    slices = [pydicom.dcmread(str(p)) for p in dcms]
    # Sort strictly by slice position along normal
    iop = [float(x) for x in slices[0].ImageOrientationPatient]
    row_dir = np.array(iop[:3], dtype=np.float64)
    col_dir = np.array(iop[3:], dtype=np.float64)
    normal = np.cross(row_dir, col_dir)
    normal /= np.linalg.norm(normal)
    s_list = []
    for ds in slices:
        ipp = np.array([float(x) for x in ds.ImagePositionPatient], dtype=np.float64)
        s_list.append((float(np.dot(ipp, normal)), ds))
    s_list.sort(key=lambda t: t[0])

    ps = [float(x) for x in s_list[0][1].PixelSpacing]
    diffs = [s_list[i + 1][0] - s_list[i][0] for i in range(len(s_list) - 1)]
    dz = float(np.median([d for d in diffs if d > 1e-4]))
    rows, cols = int(s_list[0][1].Rows), int(s_list[0][1].Columns)
    nz = len(s_list)
    vol = np.zeros((cols, rows, nz), dtype=np.float32)
    for k, (_p, ds) in enumerate(s_list):
        arr = ds.pixel_array.astype(np.float32)
        arr = arr * float(getattr(ds, "RescaleSlope", 1.0)) + float(getattr(ds, "RescaleIntercept", 0.0))
        vol[:, :, k] = arr.T

    # Intrinsic orthogonal DICOM axes -> straight 0-deg RAS+ (NO oblique rotation baked in!)
    # Determine which sign maps row_dir/col_dir/normal to +R/+A/+S in LPS->RAS
    lps_to_ras = np.diag([-1.0, -1.0, 1.0])
    r_ras = lps_to_ras @ row_dir
    c_ras = lps_to_ras @ col_dir
    n_ras = lps_to_ras @ normal
    print(f"  raw dims=({cols},{rows},{nz}), sp=({ps[1]:.3f},{ps[0]:.3f},{dz:.3f}) mm")
    print(f"  RAS axes: row={np.round(r_ras,2)}, col={np.round(c_ras,2)}, norm={np.round(n_ras,2)}")

    aff = np.eye(4, dtype=np.float64)
    # Snap nearly-cardinal axes cleanly to exact identity signs so Axial knee is 0.0 deg straight!
    def snap_axis(v):
        idx = int(np.argmax(np.abs(v)))
        out = np.zeros(3)
        out[idx] = 1.0 if v[idx] >= 0 else -1.0
        return out
    aff[:3, 0] = snap_axis(r_ras) * ps[1]
    aff[:3, 1] = snap_axis(c_ras) * ps[0]
    aff[:3, 2] = snap_axis(n_ras) * dz
    aff[:3, 3] = -0.5 * (aff[:3, :3] @ np.array([cols - 1, rows - 1, nz - 1], dtype=float))

    img = nib.as_closest_canonical(nib.Nifti1Image(vol, aff))
    sh = img.shape
    sp_cur = np.linalg.norm(img.affine[:3, :3], axis=0)
    print(f"  canonical knee shape={sh}, sp={np.round(sp_cur,3)}, ext={np.round(np.array(sh)*sp_cur,1)} mm")

    w_min = -0.5 * np.array(sh) * sp_cur
    w_max = 0.5 * np.array(sh) * sp_cur
    # Resample to crisp 0.90 mm isotropic (200 x 200 x 112 -> ~3 MB per file!)
    shape, sp, grid_aff = world_grid_rect(w_min, w_max, target_spacing=0.90, max_dims=(204, 204, 160))
    print(f"  target grid: {shape}, sp={sp:.2f} mm, ext={np.round(np.array(shape)*sp,1)} mm")

    base = norm_01(resample_to_grid(img, shape, grid_aff))
    # Verify skin-to-skin completeness on mid-axial edges
    mid_ax = base[:, :, shape[2] // 2]
    print(f"  mid-axial border occupancy (should be near 0): L={np.mean(mid_ax[0,:]>0.15):.3f}, R={np.mean(mid_ax[-1,:]>0.15):.3f}, T={np.mean(mid_ax[:,0]>0.15):.3f}, B={np.mean(mid_ax[:,-1]>0.15):.3f}")

    fg = compute_fg(base, thresh=0.04)
    base *= fg

    # KneeBones3Dify is 3D SST2 (non-fat-sat steady-state T2: bright marrow/fat, bright fluid, mid muscle, dark cortex/menisci/ligaments)
    base_sm = gaussian_filter(base, sigma=1.1)
    t2 = base.copy()
    # Marrow/fat in SST2 is bright (0.45..0.85) with smooth interior gradients
    fat_prob = sigmoid((base_sm - 0.44) * 11.0) * fg
    fluid_prob = sigmoid((base_sm - 0.78) * 12.0) * fg
    mid_musc = sigmoid((base_sm - 0.12) * 12.0) * sigmoid((0.46 - base_sm) * 10.0) * fg
    # T1: bright marrow/fat, dark fluid, intermediate muscle/cartilage
    t1 = norm_01(base * (1.0 - 0.72 * fluid_prob) + 0.16 * fat_prob) * fg
    # PD: balanced high-SNR soft tissue + cartilage + marrow
    pd = norm_01(0.62 * base + 0.38 * np.power(base, 0.75) * (1.0 - 0.25 * fluid_prob)) * fg
    # STIR: strongly suppress bright marrow/subcut fat while keeping cartilage rim, fluid & muscle visible
    stir = norm_01((0.82 * base + 0.55 * fluid_prob) * (1.0 - 0.88 * fat_prob) + 0.12 * mid_musc) * fg

    return finalize(
        region="knee",
        label="Knee (Full 3D)",
        raw_vols={"T1": t1, "T2": t2, "PD": pd, "STIR": stir},
        sp=sp,
        contrasts=["T1", "T2", "PD", "STIR"],
        source_attribution="KneeBones3Dify 3D SST2 Knee MRI (Zenodo 10534328, 286 slices 0.352mm isotropic DICOM, straight axial)",
        default_fov_mm=180,
    )


def process_abdomen_v2() -> dict:
    print("\n=== PROCESS ABDOMEN V2 (Mid-Lungs to Full Pelvis) ===")
    adir = CACHE_DIR / "abdomen_v2"
    # Pick best full-AP downloaded candidate (prefer s0326, s0244, s0333, s0331 over thin-AP s0041)
    chosen = None
    for sid in ("s0175", "s0250", "s0326", "s0244", "s0333", "s0331", "s0041"):
        p = adir / f"{sid}_mri.nii.gz"
        if not p.exists():
            continue
        im = nib.as_closest_canonical(nib.load(str(p)))
        sp_c = np.linalg.norm(im.affine[:3, :3], axis=0)
        ext_c = np.array(im.shape[:3]) * sp_c
        print(f"  candidate {sid}: shape={im.shape}, sp={np.round(sp_c,2)}, ext={np.round(ext_c,1)}")
        if ext_c[1] >= 180 and ext_c[2] >= 380:
            chosen = (sid, im)
            break
    if chosen is None:
        # Fallback to largest Y*Z volume
        for p in sorted(adir.glob("*_mri.nii.gz")):
            im = nib.as_closest_canonical(nib.load(str(p)))
            sp_c = np.linalg.norm(im.affine[:3, :3], axis=0)
            ext_c = np.array(im.shape[:3]) * sp_c
            if chosen is None:
                chosen = (p.name.split("_")[0], im)
            else:
                sp_prev = np.linalg.norm(chosen[1].affine[:3, :3], axis=0)
                ext_prev = np.array(chosen[1].shape[:3]) * sp_prev
                if ext_c[1] * ext_c[2] > ext_prev[1] * ext_prev[2]:
                    chosen = (p.name.split("_")[0], im)
    sid, img = chosen
    print(f"  => SELECTED ABDOMEN+PELVIS: {sid}")

    aff = img.affine
    sh = img.shape
    c = np.array([[i*(sh[0]-1), j*(sh[1]-1), k*(sh[2]-1), 1] for i in (0,1) for j in (0,1) for k in (0,1)], dtype=float).T
    cw = aff @ c
    w_min = cw[:3].min(axis=1)
    w_max = cw[:3].max(axis=1)

    # Check lung / bladder masks if available to crop excess neck/thigh while guaranteeing mid-lungs through full pelvis!
    lung_l = adir / f"{sid}_lung_left.nii.gz"
    bladder = adir / f"{sid}_urinary_bladder.nii.gz"
    sacrum = adir / f"{sid}_sacrum.nii.gz"
    if lung_l.exists():
        lm = nib.as_closest_canonical(nib.load(str(lung_l)))
        zs = np.where(lm.get_fdata().max(axis=(0, 1)) > 0.5)[0]
        if zs.size > 0:
            z_lung_mid = (0.40 * zs[0] + 0.60 * zs[-1]) * abs(lm.affine[2, 2]) + lm.affine[2, 3]
            z_lung_top = zs[-1] * abs(lm.affine[2, 2]) + lm.affine[2, 3]
            w_max[2] = min(w_max[2], max(z_lung_mid + 35.0, z_lung_top + 15.0))
    if bladder.exists():
        bm = nib.as_closest_canonical(nib.load(str(bladder)))
        zs = np.where(bm.get_fdata().max(axis=(0, 1)) > 0.5)[0]
        if zs.size > 0:
            z_low = zs[0] * abs(bm.affine[2, 2]) + bm.affine[2, 3]
            w_min[2] = max(w_min[2], z_low - 65.0)
    elif sacrum.exists():
        bm = nib.as_closest_canonical(nib.load(str(sacrum)))
        zs = np.where(bm.get_fdata().max(axis=(0, 1)) > 0.5)[0]
        if zs.size > 0:
            z_low = zs[0] * abs(bm.affine[2, 2]) + bm.affine[2, 3]
            w_min[2] = max(w_min[2], z_low - 95.0)
    elif (w_max[2] - w_min[2]) > 850:
        # Whole-body scan without lung mask: crop cleanly to mid-lungs..pelvis/upper-thighs (~680 mm)
        z_span = w_max[2] - w_min[2]
        w_min[2] = w_min[2] + z_span * 0.14
        w_max[2] = w_max[2] - z_span * 0.22

    print(f"  crop world Z: [{w_min[2]:.1f}, {w_max[2]:.1f}] (height={w_max[2]-w_min[2]:.1f} mm)")
    shape, sp, grid_aff = world_grid_rect(w_min, w_max, target_spacing=2.0, max_dims=(224, 180, 320))
    print(f"  target grid: {shape}, sp={sp:.2f} mm, ext={np.round(np.array(shape)*sp,1)} mm")

    t1 = norm_01(resample_to_grid(img, shape, grid_aff))
    fg = compute_fg(t1, thresh=0.04)
    t1 *= fg
    # Keep genuine air/lungs/bowel gas/cortex DARK and preserve crisp organ texture from real T1w torso
    sig_present = sigmoid((t1 - 0.08) * 28.0) * fg
    fat_prob = sigmoid((t1 - 0.48) * 11.0) * sig_present
    very_bright = sigmoid((t1 - 0.65) * 12.0) * sig_present
    liver_mid = sigmoid((t1 - 0.16) * 12.0) * sigmoid((0.46 - t1) * 10.0) * sig_present

    # T2: bright fluid/vessels/fat, darker liver parenchyma, rich organ texture preserved (no flat-gray lift)
    t2 = norm_01(np.power(np.clip(t1, 0.0, 1.0), 1.15) * 0.90 + 0.35 * very_bright + 0.14 * fat_prob - 0.06 * liver_mid) * sig_present
    # PD: high-SNR balanced soft-tissue weighting
    pd = norm_01(np.power(np.clip(0.62 * t1 + 0.44 * t2, 0.0, 1.0), 0.92)) * sig_present
    # STIR: suppress subcut/visceral fat while keeping vessels/fluid/kidneys/spleen bright
    stir = norm_01((0.95 * t2 + 0.42 * very_bright + 0.12 * liver_mid) * (1.0 - 0.72 * fat_prob)) * sig_present

    return finalize(
        region="abdomen",
        label="Abdomen & Pelvis",
        raw_vols={"T1": t1, "T2": t2, "PD": pd, "STIR": stir},
        sp=sp,
        contrasts=["T1", "T2", "PD", "STIR"],
        source_attribution=f"TotalSegmentator MRI v200 ({sid}, Zenodo 14710732, Mid-Lungs through Full Pelvis)",
        default_fov_mm=min(420, int(round(shape[0] * sp * 0.96))),
    )


def main():
    import argparse
    ap = argparse.ArgumentParser()
    ap.add_argument("--regions", nargs="*", default=["spine", "knee", "abdomen"])
    args = ap.parse_args()

    if "spine" in args.regions:
        process_spine_v2()
    if "knee" in args.regions:
        process_knee_v2()
    if "abdomen" in args.regions:
        process_abdomen_v2()

    index = {}
    for r in ("brain", "spine", "knee", "abdomen"):
        mp = OUT_DIR / r / "manifest.json"
        if mp.exists():
            index[r] = json.loads(mp.read_text())
    (OUT_DIR / "index.json").write_text(json.dumps(index, indent=2))
    print(f"\n[done] Updated {OUT_DIR / 'index.json'} ({len(index)} regions)")


if __name__ == "__main__":
    main()
