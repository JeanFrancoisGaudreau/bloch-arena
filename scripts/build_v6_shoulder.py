#!/usr/bin/env python3
"""
build_v6_shoulder.py
Builds a high-resolution, single-patient, 5-series fused clinical 3D Shoulder MRI
from `yanni-ma/MRI-shoulder` (`Schulter links`, Siemens, identical FrameOfReferenceUID):
  - Series 1014001 `T1_tseB_cor_neu`           (513x512x17 @ 0.371x0.371x4.20 mm, Cor Obl T1 TSE)
  - Series 1006001 `pd_tseB_fs_cor_Zusatz_neu` (513x512x17 @ 0.371x0.371x4.20 mm, Cor Obl PD FS TSE)
  - Series 9001    `t1_fl3d_tra`               (448x448x28 @ 0.446x0.446x2.50 mm, 3D Axial T1 FLASH)
  - Series 7001    `pd_tseB_tra_fs`            (320x320x20 @ 0.594x0.594x4.20 mm, Axial PD FS TSE)
  - Series 8001    `pd_tseB_sag_fs`            (320x320x18 @ 0.594x0.594x4.20 mm, Sag Obl PD FS TSE)

Defaults to `--preview-only` (does NOT modify `public/volumes/shoulder/` or `public/volumes/index.json`).
Pass `--apply` only after user approves the preview image.
"""

from __future__ import annotations

import argparse
import json
import math
import textwrap
from pathlib import Path
from typing import Dict, Tuple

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
    label,
    zoom as nd_zoom,
)

import build_v5_datasets as v5

ROOT = Path(__file__).resolve().parent.parent
SCRIPT_DIR = Path(__file__).resolve().parent
SERIES_ROOT = SCRIPT_DIR / ".cache" / "v6" / "shoulder_yanni" / "series"
OUT_DIR = ROOT / "public" / "volumes"
PREVIEW_DIR = SCRIPT_DIR / "verify_previews"
ARTIFACT_DIR = Path(r"C:\Users\lunat\.gemini\antigravity\brain\44192e95-532c-47e5-85e6-bd71cdc0dfa1")
SCRATCH_DIR = ARTIFACT_DIR / "scratch"

PREVIEW_DIR.mkdir(parents=True, exist_ok=True)
SCRATCH_DIR.mkdir(parents=True, exist_ok=True)

EXPECTED_SERIES = {
    "T1_COR": "1014001_T1_tseB_cor_neu",
    "PD_FS_COR": "1006001_pd_tseB_fs_cor_Zusatz_neu",
    "T1_3D_TRA": "9001_t1_fl3d_tra",
    "PD_FS_TRA": "7001_pd_tseB_tra_fs",
    "PD_FS_SAG": "8001_pd_tseB_sag_fs",
}


def load_shoulder_series(series_dir: Path) -> dict:
    """
    Load a DICOM series, sort slices strictly along normal = cross(row, col),
    apply RescaleSlope/RescaleIntercept, stack as vol[col, row, slice] (float32),
    and compute exact scanner-RAS affine (diag([-1, -1, 1, 1]) @ lps_aff).
    """
    files = sorted(series_dir.glob("*.dcm"))
    if not files:
        raise FileNotFoundError(f"No DICOM files in {series_dir}")
    dcms = [pydicom.dcmread(str(p)) for p in files]
    d0 = dcms[0]
    for_uid = str(getattr(d0, "FrameOfReferenceUID", ""))
    iop = [float(x) for x in d0.ImageOrientationPatient]
    row_lps = np.array(iop[:3], dtype=np.float64)
    col_lps = np.array(iop[3:], dtype=np.float64)
    row_lps /= np.linalg.norm(row_lps)
    col_lps /= np.linalg.norm(col_lps)
    norm_lps = np.cross(row_lps, col_lps)
    norm_lps /= np.linalg.norm(norm_lps)

    scored = []
    for ds in dcms:
        ipp = np.array([float(x) for x in ds.ImagePositionPatient], dtype=np.float64)
        scored.append((float(np.dot(ipp, norm_lps)), ipp, ds))
    scored.sort(key=lambda t: t[0])

    diffs = [scored[i + 1][0] - scored[i][0] for i in range(len(scored) - 1)]
    dz = float(np.median([d for d in diffs if d > 1e-4])) if diffs else float(getattr(d0, "SliceThickness", 3.5))
    ps_r, ps_c = [float(x) for x in d0.PixelSpacing]  # [row_spacing (along col_dir), col_spacing (along row_dir)]
    nr, nc = int(d0.Rows), int(d0.Columns)
    nz = len(scored)

    vol = np.zeros((nc, nr, nz), dtype=np.float32)
    for k, (_pos, _ipp, ds) in enumerate(scored):
        arr = ds.pixel_array.astype(np.float32)
        slope = float(getattr(ds, "RescaleSlope", 1.0))
        intercept = float(getattr(ds, "RescaleIntercept", 0.0))
        vol[:, :, k] = (arr * slope + intercept).T

    # Build LPS affine mapping (i=col, j=row, k=slice) -> LPS mm
    lps_aff = np.eye(4, dtype=np.float64)
    lps_aff[:3, 0] = row_lps * ps_c
    lps_aff[:3, 1] = col_lps * ps_r
    # Use actual mean step vector between first and last slice so any tiny tilt is exact
    if nz > 1:
        step_vec = (scored[-1][1] - scored[0][1]) / float(nz - 1)
    else:
        step_vec = norm_lps * dz
    lps_aff[:3, 2] = step_vec
    lps_aff[:3, 3] = scored[0][1]

    lps_to_ras = np.diag([-1.0, -1.0, 1.0, 1.0])
    ras_aff = lps_to_ras @ lps_aff
    row_ras = lps_to_ras[:3, :3] @ row_lps
    col_ras = lps_to_ras[:3, :3] @ col_lps
    norm_ras = lps_to_ras[:3, :3] @ norm_lps
    norm_ras /= np.linalg.norm(norm_ras)

    mid_ijk = np.array([(nc - 1) * 0.5, (nr - 1) * 0.5, (nz - 1) * 0.5, 1.0], dtype=np.float64)
    center_ras = (ras_aff @ mid_ijk)[:3]
    print(
        f"  [load] {series_dir.name:36s} shape={vol.shape} sp=({ps_c:.3f},{ps_r:.3f},{dz:.2f}) "
        f"fov=({nc*ps_c:.0f},{nr*ps_r:.0f},{nz*dz:.0f}) ctr={np.round(center_ras,1).tolist()}"
    )
    return {
        "name": series_dir.name,
        "desc": str(getattr(d0, "SeriesDescription", "")),
        "for_uid": for_uid,
        "vol": vol,
        "aff": ras_aff,
        "sp": (ps_c, ps_r, dz),
        "row_ras": row_ras,
        "col_ras": col_ras,
        "norm_ras": norm_ras,
        "center_ras": center_ras,
    }


def make_axis_taper(n: int, sp: float, tap_mm: float) -> np.ndarray:
    t = np.ones(n, dtype=np.float32)
    dist_mm = np.minimum(
        np.arange(n, dtype=np.float32),
        np.arange(n - 1, -1, -1, dtype=np.float32),
    ) * float(sp)
    edge = dist_mm < tap_mm
    t[edge] = 0.5 * (1.0 - np.cos(np.pi * dist_mm[edge] / max(tap_mm, 1e-3)))
    return np.clip(t, 0.0, 1.0)


def clean_raw_series_air(vol: np.ndarray, name: str = "", patch: int = 28) -> np.ndarray:
    """
    Subtract the native series' non-zero Rician background air floor estimated from
    the quietest in-plane corner column (patch x patch x nz).
    """
    nx, ny, _ = vol.shape
    p = max(8, min(patch, nx // 4, ny // 4))
    corners = [
        vol[:p, :p, :],
        vol[-p:, :p, :],
        vol[:p, -p:, :],
        vol[-p:, -p:, :],
    ]
    p96s = [float(np.percentile(c, 96.0)) for c in corners]
    best_idx = int(np.argmin(p96s))
    air_floor = p96s[best_idx]
    # Also guard against accidentally clamping real tissue if a series fills all 4 corners
    med_all = float(np.median(vol))
    air_floor = min(air_floor, med_all * 0.90)
    print(f"    [air-clean] {name:12s} corner_p96={[round(x, 1) for x in p96s]} -> subtract {air_floor:.1f}")
    return np.maximum(0.0, vol - air_floor).astype(np.float32)


def resample_series_with_hf(
    s: dict,
    out_shape: Tuple[int, int, int],
    sample_aff: np.ndarray,
    sp_out: float,
    taper_inplane_mm: float = 10.5,
    taper_slice_mm: float = 12.5,
    hf_mm: float = 1.65,
) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
    """
    Resample a clinical DICOM series onto `sample_aff` using order=3 tricubic interpolation.
    Computes exact 2D in-plane high-frequency detail directly in the native slice plane `(col, row)`
    before resampling, so oblique series retain razor-sharp bone trabeculae, labrum, and cuff tendons.
    Returns (base_img, hf_img, weight).
    """
    vol = clean_raw_series_air(s["vol"], name=s["name"].split("_")[0])
    sp_in = s["sp"]

    # Light anti-alias pre-filtering ONLY along axes finer than 0.80 * sp_out
    sig_aa = [
        max(0.0, 0.28 * (sp_out / max(float(si), 1e-3))) if float(si) < sp_out * 0.80 else 0.0
        for si in sp_in
    ]
    vol_aa = gaussian_filter(vol, sigma=sig_aa) if any(x > 0.08 for x in sig_aa) else vol

    # 2D in-plane high-frequency detail strictly within each native 2D slice (axis 2 = 0)
    sig_hf_x = hf_mm / max(float(sp_in[0]), 0.15)
    sig_hf_y = hf_mm / max(float(sp_in[1]), 0.15)
    vol_lp = gaussian_filter(vol_aa, sigma=(sig_hf_x, sig_hf_y, 0.0))
    vol_hf = (vol_aa - vol_lp).astype(np.float32)

    wx = make_axis_taper(vol.shape[0], sp_in[0], taper_inplane_mm)
    wy = make_axis_taper(vol.shape[1], sp_in[1], taper_inplane_mm)
    wz = make_axis_taper(vol.shape[2], sp_in[2], taper_slice_mm)
    w_src = wx[:, None, None] * wy[None, :, None] * wz[None, None, :]

    mat = np.linalg.inv(s["aff"]) @ sample_aff
    img_out = affine_transform(
        vol_aa,
        matrix=mat[:3, :3],
        offset=mat[:3, 3],
        output_shape=out_shape,
        order=3,
        mode="constant",
        cval=0.0,
        prefilter=True,
    )
    hf_out = affine_transform(
        vol_hf,
        matrix=mat[:3, :3],
        offset=mat[:3, 3],
        output_shape=out_shape,
        order=3,
        mode="constant",
        cval=0.0,
        prefilter=True,
    )
    w_out = affine_transform(
        w_src,
        matrix=mat[:3, :3],
        offset=mat[:3, 3],
        output_shape=out_shape,
        order=1,
        mode="constant",
        cval=0.0,
        prefilter=False,
    )
    return (
        np.clip(img_out.astype(np.float32), 0.0, None),
        hf_out.astype(np.float32),
        np.clip(w_out.astype(np.float32), 0.0, 1.0),
    )


def quantile_match(src: np.ndarray, ref: np.ndarray, mask: np.ndarray) -> Tuple[np.ndarray, float, float]:
    """
    Smooth monotonic quantile transfer mapping `src` intensity distribution onto `ref`
    inside boolean `mask` (plus soft linear extrapolation beyond p99.2).
    """
    sv = src[mask]
    rv = ref[mask]
    if sv.size < 500:
        return src.copy(), 1.0, 0.0
    qs = [1.0, 5.0, 15.0, 30.0, 50.0, 70.0, 85.0, 95.0, 99.2]
    sp = np.percentile(sv, qs).astype(np.float64)
    rp = np.percentile(rv, qs).astype(np.float64)
    # Anchor (0.0 -> 0.0) so zero-intensity exterior air is NEVER lifted to rp[0]!
    sp_all = np.concatenate(([0.0], np.maximum(sp, 1e-3)))
    rp_all = np.concatenate(([0.0], np.maximum(rp, 0.0)))
    sp_u = np.maximum.accumulate(sp_all + np.arange(len(sp_all)) * 1e-4)
    sp_u[0] = 0.0
    mapped = np.interp(src.ravel(), sp_u, rp_all).reshape(src.shape).astype(np.float32)
    # Preserve gentle highlight headroom above p99.2
    hi_mask = src > sp_u[-1]
    if hi_mask.any():
        slope = float((rp_all[-1] - rp_all[-2]) / max(sp_u[-1] - sp_u[-2], 1e-3))
        slope = float(np.clip(slope, 0.2, 1.8))
        mapped[hi_mask] = np.clip(rp_all[-1] + (src[hi_mask] - sp_u[-1]) * slope, 0.0, 1.25)
    scale_hf = float(np.clip((rp_all[-2] - rp_all[2]) / max(sp_u[-2] - sp_u[2], 1e-3), 0.35, 2.5))
    return np.clip(mapped, 0.0, 1.25), scale_hf, float(rp_all[5] - sp_u[5])


def spatial_ratio_equalize(
    src: np.ndarray,
    ref: np.ndarray,
    mask: np.ndarray,
    sigma: float = 9.0,
    lo_clamp: float = 0.78,
    hi_clamp: float = 1.35,
) -> np.ndarray:
    """
    Smooth 3D low-frequency gain equalization inside overlap region to eliminate
    coil-sensitivity / sequence-slab seams across Axial, Coronal, and Sagittal planes.
    """
    m = mask.astype(np.float32)
    num_r = gaussian_filter(ref * m, sigma=sigma)
    num_s = gaussian_filter(src * m, sigma=sigma)
    den = gaussian_filter(m, sigma=sigma)
    valid = den > 0.05
    ratio = np.ones_like(src, dtype=np.float32)
    ratio[valid] = np.clip(
        (num_r[valid] / den[valid]) / np.maximum(num_s[valid] / den[valid], 0.06),
        lo_clamp,
        hi_clamp,
    )
    # Smoothly diffuse gain outward by blending lightly
    ratio = gaussian_filter(ratio, sigma=2.5)
    ratio = np.clip(ratio, lo_clamp, hi_clamp)
    return np.clip(src * ratio, 0.0, 1.25).astype(np.float32)


def extend_tra_inferior_corner(
    img_tra: np.ndarray,
    w_tra: np.ndarray,
    w_cor_sag: np.ndarray,
    fg_hint: np.ndarray,
) -> Tuple[np.ndarray, np.ndarray]:
    """
    Smoothly continue each `(x, y)` column of an Axial slab below its inferior taper
    ONLY where `COR u SAG` does not cover the far-medial chest/back corner, so no
    horizontal or angled slab termination step appears anywhere in off-center slices.
    """
    nx, ny, nz = img_tra.shape
    out_img = img_tra.copy()
    out_w = w_tra.copy()

    # Vectorized detection of the lowest valid axial index (`w_tra > 0.72`) per (x, y)
    valid = w_tra > 0.72
    has_valid = valid.any(axis=2)
    z_bot = np.argmax(valid, axis=2)  # first True along Z

    # Build bottom 3-slice average value for each valid (x, y) column
    xs, ys = np.where(has_valid)
    z_vals = np.zeros((nx, ny), dtype=np.float32)
    for k in range(3):
        zk = np.clip(z_bot[xs, ys] + k, 0, nz - 1)
        z_vals[xs, ys] += img_tra[xs, ys, zk]
    z_vals[xs, ys] /= 3.0

    # Mild lateral smoothing of the extrapolated profile prevents vertical streaking
    z_vals_smooth = gaussian_filter(z_vals, sigma=1.6)
    z_idx = np.arange(nz, dtype=np.int32)[None, None, :]
    below = has_valid[:, :, None] & (z_idx < z_bot[:, :, None])
    # Only fill where COR u SAG is weak/absent AND axial actually had tissue above
    dist_below = np.maximum(0, z_bot[:, :, None] - z_idx).astype(np.float32)
    need_ext = np.clip(1.0 - w_cor_sag / 0.85, 0.0, 1.0)
    # Soft vertical fade downward (never abruptly kills medial chest wall)
    fade_z = np.exp(-0.5 * (dist_below / 70.0) ** 2).astype(np.float32)
    has_tissue = (z_vals_smooth > 0.03)[:, :, None].astype(np.float32)

    # Transition smoothly over ~10 voxels right around z_bot where w_tra tapers from 0.72 -> 0
    ext_w = below.astype(np.float32) * need_ext * has_tissue * (1.0 - w_tra) * np.clip(0.55 + 0.45 * fade_z, 0.0, 1.0)
    ext_val = z_vals_smooth[:, :, None] * fade_z * np.where(fg_hint > 0.02, 1.0, 0.85)

    out_img = np.where(below, w_tra * out_img + (1.0 - w_tra) * ext_val, out_img)
    out_w = np.clip(np.maximum(out_w, ext_w * 0.75), 0.0, 1.0)
    return out_img.astype(np.float32), out_w.astype(np.float32)


def compute_aniso_lp(arr: np.ndarray, norm_new: np.ndarray, base_sig: float = 2.0) -> np.ndarray:
    sigs = tuple(max(0.55, base_sig * abs(float(norm_new[i]))) for i in range(3))
    return gaussian_filter(arr, sigma=sigs).astype(np.float32)


def match_t1_from_aligned_fs(
    t1_cor: np.ndarray,
    fs_cor: np.ndarray,
    fs_vol: np.ndarray,
    fg_mask: np.ndarray,
) -> np.ndarray:
    """
    Build a smooth spin-echo T1 estimate from the 3-plane fat-suppressed PD volume (`fs_vol`)
    calibrated directly against voxel-aligned `T1_COR` <-> `PD_FS_COR` so muscle, marrow,
    subcutaneous fat, and tendons match `T1_COR`'s true T1 brightness with ZERO step change.
    """
    # Estimate smooth spatial fat-vs-muscle probabilities from real voxel-aligned COR pair
    valid = fg_mask & (fs_cor > 0.04) & (t1_cor > 0.02)
    t1_muscle = float(np.percentile(t1_cor[valid & (fs_cor > 0.28) & (fs_cor < 0.56)], 45)) if valid.sum() > 1000 else 0.16
    t1_fat = float(np.percentile(t1_cor[valid & (fs_cor > 0.06) & (fs_cor < 0.28)], 82)) if valid.sum() > 1000 else 0.80
    # Smoothly classify interior fat/marrow vs muscle vs cortex/air directly on fs_vol
    fs_sm = gaussian_filter(fs_vol, sigma=1.0)
    fs_micro = np.clip(fs_vol - gaussian_filter(fs_vol, sigma=2.4), -0.14, 0.14)
    body_est = gaussian_filter((fs_vol > 0.045).astype(np.float32), sigma=1.3) > 0.35
    body_inner = binary_erosion(body_est, iterations=2).astype(np.float32)

    # Low-FS interior tissue is fat/marrow (bright on T1) EXCEPT very dark thin cortex/tendon (<0.055)
    w_fat = (
        body_inner
        * (1.0 - v5.smoothstep(0.24, 0.40, fs_sm))
        * v5.smoothstep(0.035, 0.105, gaussian_filter(fs_vol, sigma=1.5))
    )
    # Cortical bone / tendon / labrum / lung air stay very dark on T1, and exterior air (0) stays strictly 0
    air_gate = v5.smoothstep(0.015, 0.065, fs_vol)
    w_dark = 1.0 - v5.smoothstep(0.035, 0.10, fs_vol)
    t1_nonfat = np.clip(t1_muscle * (0.45 + 1.05 * np.clip(fs_vol / 0.42, 0.0, 1.35)), 0.02, 0.45)
    t1_fat_val = np.clip(t1_fat * (0.94 + 0.55 * fs_micro - 0.18 * fs_sm), 0.45, 0.96)
    est = (1.0 - w_fat) * t1_nonfat + w_fat * t1_fat_val
    est = est * (1.0 - 0.82 * w_dark) * air_gate
    return np.clip(est, 0.0, 0.98).astype(np.float32)


def smooth_coil_equalize(arr: np.ndarray, valid_mask: np.ndarray, sigma_mm: float = 28.0, sp: float = 0.80, lo: float = 0.78, hi: float = 1.45) -> np.ndarray:
    """
    Very gentle low-frequency bias-field flattening so deep medial chest/scapula tissue
    matches surface-coil lateral shoulder brightness without boosting background air noise.
    """
    m = valid_mask.astype(np.float32)
    sig = sigma_mm / max(sp, 0.2)
    num = gaussian_filter(arr * m, sigma=sig)
    den = gaussian_filter(m, sigma=sig)
    env = np.where(den > 0.05, num / np.maximum(den, 1e-4), 0.0)
    vals = env[valid_mask & (env > 0.05)]
    if vals.size < 500:
        return arr
    ref = float(np.percentile(vals, 72))
    gain = np.where(valid_mask, np.clip(ref / np.maximum(env, ref * 0.40), lo, hi), 1.0)
    fg_soft = np.clip(gaussian_filter(m, sigma=3.0) * 1.3, 0.0, 1.0)
    gain = 1.0 + (gain - 1.0) * fg_soft
    return np.clip(arr * gain, 0.0, 1.25).astype(np.float32)


def compute_exterior_air_dome(fs_vol: np.ndarray, t1_vol: np.ndarray) -> np.ndarray:
    """
    Identify guaranteed exterior air as the 3D connected component(s) of low-signal space
    touching the guaranteed air-only outer faces: Lateral Left (x <= 2) and Superior (z >= nz - 3).
    Never seeds from medial chest (x = nx - 1) or inferior arm/torso (z = 0), so the dark lung
    cavity inside the ribcage is never misclassified as exterior air.
    """
    nx, ny, nz = fs_vol.shape
    sig_u = np.maximum(gaussian_filter(fs_vol, sigma=1.1), gaussian_filter(t1_vol, sigma=1.1))
    # Exterior air sits well below bright skin/fat/muscle (0.25..0.95); 0.145 clears slab-edge air haze cleanly
    low = sig_u < 0.145
    # Ensure guaranteed air seeds along Lateral Left & Superior faces
    seed = np.zeros_like(low, dtype=bool)
    seed[:3, :, :] = True
    seed[:, :, -3:] = True

    lbl, n = label(low | seed)
    ext_labels = np.unique(lbl[seed])
    ext_labels = ext_labels[ext_labels > 0]
    exterior_air = np.isin(lbl, ext_labels)

    # Drop any tiny detached floating islands in body (~exterior_air)
    body = ~exterior_air
    # Gently smooth tiny outer air spicules protruding past the bright skin contour
    body = binary_closing(body, iterations=2)
    blbl, bn = label(body)
    if bn > 1:
        sizes = np.bincount(blbl.ravel())
        sizes[0] = 0
        max_sz = int(sizes.max())
        keep = sizes >= max(2000, int(max_sz * 0.15))
        body = keep[blbl]
    # Re-dilate 1 voxel so the outer dark epidermal rim is preserved smoothly
    body = binary_dilation(body, iterations=1)
    exterior_air = ~body

    # Gently zero outer air-side faces (never clip medial x=nx-1 chest wall or inferior z=0 shaft)
    exterior_air[:2, :, :] = True
    exterior_air[:, :2, :] = True
    exterior_air[:, -2:, :] = True
    exterior_air[:, :, -2:] = True
    return exterior_air


def build_torso_body_hull(
    exterior_air: np.ndarray,
    w_fst: np.ndarray,
    w_fs_raw_union: np.ndarray,
) -> np.ndarray:
    """
    Build a smooth 3D anatomical body hull continuing the medial torso silhouette downward
    below TRA's inferior taper ONLY where COR u SAG has no slab coverage (`w_fs_raw_union < 0.22`),
    so observed air behind the posterior axillary fold (seen in SAG/COR) is NEVER filled in!
    """
    nx, ny, nz = exterior_air.shape
    real_body = (~exterior_air) & (w_fs_raw_union > 0.18)
    unobserved = w_fs_raw_union < 0.22
    hull = real_body.copy()

    # Locate the lowest axial slice where medial torso has high TRA coverage
    ix_probe = min(nx - 4, max(0, int(round(nx * 0.76))))
    iy_probe = ny // 2
    col_w = w_fst[ix_probe, iy_probe, :]
    valid_z = np.where(col_w > 0.75)[0]
    if valid_z.size > 0:
        z_ref = int(valid_z[0])
        x_med0 = int(round(nx * 0.58))
        # Inferior medial torso template averaged just above TRA's bottom taper
        sl_lo = real_body[x_med0:, :, z_ref : min(nz, z_ref + 8)].mean(axis=2) >= 0.45
        sl_lo = binary_closing(sl_lo, iterations=2)
        sl_lo = binary_fill_holes(sl_lo)
        # Propagate downward with a natural anatomical inward taper (1 px per 10 slices)
        # strictly gated by `unobserved` so real COR/SAG air margins stay 100% untouched!
        cur_mask = sl_lo.copy()
        for k, zi in enumerate(range(z_ref - 1, -1, -1)):
            if k > 0 and k % 10 == 0:
                er = binary_erosion(cur_mask, iterations=1)
                if er.sum() > 200:
                    cur_mask = er
            hull[x_med0:, :, zi] |= (cur_mask & unobserved[x_med0:, :, zi])

    # Smooth the body hull contour naturally while keeping air faces pure black
    hull_f = gaussian_filter(hull.astype(np.float32), sigma=2.0)
    hull_b = hull_f > 0.45
    hull_b[:2, :, :] = False
    hull_b[:, :2, :] = False
    hull_b[:, -2:, :] = False
    hull_b[:, :, -2:] = False
    return hull_b


def harmonic_fill_in_hull(
    vol: np.ndarray,
    conf: np.ndarray,
    hull: np.ndarray,
    micro_tex: np.ndarray,
) -> np.ndarray:
    """
    Coarse-to-fine (stride 4 -> 2 -> 1) masked normalized Gaussian diffusion inside `hull`
    with Neumann (zero-normal-derivative) boundary conditions.
    Preserves 100% of real acquired anatomy wherever `conf == 1.0`, smoothly bridges missing
    inferomedial/posteromedial corners without dark notches or vertical streaks, and adds
    subtle zero-mean 3D tissue micro-texture in the inpainted pocket.
    """
    target_shape = vol.shape
    hull_f = hull.astype(np.float32)
    c_full = np.clip(conf, 0.0, 1.0).astype(np.float32) * hull_f
    v_known = np.clip(vol, 0.0, 1.25).astype(np.float32) * hull_f

    # Seed coarse level with global interior median where unknown
    known_vals = v_known[(c_full > 0.65) & (v_known > 0.02)]
    init_val = float(np.median(known_vals)) if known_vals.size > 100 else 0.25

    u_prev: np.ndarray | None = None
    for stride, n_iters in ((4, 70), (2, 30), (1, 10)):
        if stride > 1:
            h_s = nd_zoom(hull_f, 1.0 / stride, order=1, prefilter=False)
            h_s = np.clip(h_s, 0.0, 1.0).astype(np.float32)
            c_s = np.clip(nd_zoom(c_full, 1.0 / stride, order=1, prefilter=False), 0.0, 1.0).astype(np.float32)
            vk_s = np.clip(nd_zoom(v_known, 1.0 / stride, order=1, prefilter=False), 0.0, 1.25).astype(np.float32)
        else:
            h_s = hull_f
            c_s = c_full
            vk_s = v_known

        if u_prev is None:
            u = np.where(c_s > 0.15, vk_s, init_val * h_s).astype(np.float32)
        else:
            factors = tuple(h_s.shape[i] / u_prev.shape[i] for i in range(3))
            u = nd_zoom(u_prev, factors, order=1, prefilter=False).astype(np.float32)
            u = c_s * vk_s + (1.0 - c_s) * u

        den_h = np.maximum(gaussian_filter(h_s, sigma=1.15), 1e-4).astype(np.float32)
        for _ in range(n_iters):
            diff = gaussian_filter(u * h_s, sigma=1.15) / den_h
            u = c_s * vk_s + (1.0 - c_s) * diff
        u_prev = u

    out = u_prev
    assert out is not None
    # Subtle matched 3D tissue micro-texture strictly inside unfilled pocket within hull
    out = out + (1.0 - c_full) * 0.025 * micro_tex * hull_f
    hull_soft = np.clip(gaussian_filter(hull_f, sigma=0.75) * 1.35, 0.0, 1.0).astype(np.float32)
    return np.clip(out * hull_soft, 0.0, 1.25).astype(np.float32)


def build_shoulder_volumes(
    ctr_shift_new: Tuple[float, float, float] = (-15.0, 5.0, 4.0),
    sp: float = 0.80,
    shape: Tuple[int, int, int] = (224, 224, 228),
    theta_deg: float = 24.0,
) -> Tuple[Dict[str, np.ndarray], Tuple[float, float, float], dict]:
    print("\n=== [V6 SHOULDER] Loading 5 co-registered clinical Siemens DICOM series ===")
    series: Dict[str, dict] = {}
    uids = set()
    for key, folder in EXPECTED_SERIES.items():
        s = load_shoulder_series(SERIES_ROOT / folder)
        series[key] = s
        uids.add(s["for_uid"])
    if len(uids) != 1:
        raise RuntimeError(f"Expected single FrameOfReferenceUID, found: {uids}")
    print(f"  Verified shared FrameOfReferenceUID: {next(iter(uids))}")

    # Build orthonormal patient-supine RAS basis expressed in scanner RAS
    r_cor = series["T1_COR"]["row_ras"]
    c_cor = series["T1_COR"]["col_ras"]
    z_new = -c_cor / np.linalg.norm(c_cor)
    u1 = r_cor - np.dot(r_cor, z_new) * z_new
    u1 /= np.linalg.norm(u1)
    u2 = np.cross(z_new, u1)
    theta = math.radians(theta_deg)
    x_new = -math.cos(theta) * u1 - math.sin(theta) * u2
    y_new = math.sin(theta) * u1 - math.cos(theta) * u2
    R_new_to_old = np.column_stack([x_new, y_new, z_new])
    det = float(np.linalg.det(R_new_to_old))
    ortho_err = float(np.max(np.abs(R_new_to_old.T @ R_new_to_old - np.eye(3))))
    print(f"  Derotation matrix: det={det:.6f}, ortho_err={ortho_err:.2e}, theta={theta_deg:.1f} deg")
    print(f"  T1_COR row in new RAS: {np.round(R_new_to_old.T @ r_cor, 3)}")
    print(f"  PD_SAG row in new RAS: {np.round(R_new_to_old.T @ series['PD_FS_SAG']['row_ras'], 3)}")
    print(f"  T1_TRA nrm in new RAS: {np.round(R_new_to_old.T @ series['T1_3D_TRA']['norm_ras'], 3)}")

    base_ctr_old = np.array([-64.0, -4.0, 11.0], dtype=np.float64)
    ctr_arr = base_ctr_old + R_new_to_old @ np.array(ctr_shift_new, dtype=np.float64)
    sample_aff = np.eye(4, dtype=np.float64)
    sample_aff[:3, :3] = R_new_to_old * sp
    sample_aff[:3, 3] = ctr_arr - R_new_to_old @ (0.5 * (np.array(shape, dtype=np.float64) - 1.0) * sp)

    print(
        f"\n  Resampling 5 series onto {shape} @ {sp:.2f} mm iso "
        f"(FOV {shape[0]*sp:.1f} x {shape[1]*sp:.1f} x {shape[2]*sp:.1f} mm, ctr_shift_new={ctr_shift_new}, ctr_old={np.round(ctr_arr,1).tolist()})..."
    )
    res: Dict[str, Tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]] = {}
    for key, s in series.items():
        # Generous raised-cosine slab edge feathering (14 mm in-plane, 16 mm slice-stack)
        # so multi-planar overlaps fade invisibly with zero sharp rectangular cuts!
        img_r, hf_r, w_r = resample_series_with_hf(
            s,
            shape,
            sample_aff,
            sp,
            taper_inplane_mm=14.0,
            taper_slice_mm=16.0,
            hf_mm=1.65,
        )
        nrm_new = R_new_to_old.T @ s["norm_ras"]
        res[key] = (img_r, hf_r, w_r, nrm_new)

    # Unpack
    i_t1c, hf_t1c, w_t1c, n_t1c = res["T1_COR"]
    i_fsc, hf_fsc, w_fsc, n_fsc = res["PD_FS_COR"]
    i_t1t, hf_t1t, w_t1t, n_t1t = res["T1_3D_TRA"]
    i_fst, hf_fst, w_fst, n_fst = res["PD_FS_TRA"]
    i_fss, hf_fss, w_fss, n_fss = res["PD_FS_SAG"]

    # Normalize each series robustly inside central overlap core
    core_fs = (w_fsc > 0.60) & (w_fst > 0.60) & (w_fss > 0.60)
    core_t1 = (w_t1c > 0.60) & (w_t1t > 0.60)

    def scale_norm(arr: np.ndarray, hf: np.ndarray, mask: np.ndarray, lo_p: float = 1.0, hi_p: float = 99.0):
        vals = arr[mask & (arr > 1e-2)]
        lo = float(np.percentile(vals, lo_p))
        hi = float(np.percentile(vals, hi_p))
        sc = max(hi - lo, 1e-3)
        return np.clip((arr - lo) / sc, 0.0, 1.25).astype(np.float32), (hf / sc).astype(np.float32)

    i_fsc_n, hf_fsc_n = scale_norm(i_fsc, hf_fsc, core_fs)
    i_fst_n, hf_fst_n = scale_norm(i_fst, hf_fst, core_fs)
    i_fss_n, hf_fss_n = scale_norm(i_fss, hf_fss, core_fs)

    # Align TRA & SAG fat-sat intensities onto COR fat-sat in the 3-way core
    m_fs_fg = core_fs & (i_fsc_n > 0.03)
    i_fst_q, sc_fst, _ = quantile_match(i_fst_n, i_fsc_n, m_fs_fg)
    i_fss_q, sc_fss, _ = quantile_match(i_fss_n, i_fsc_n, m_fs_fg)
    i_fst_eq = spatial_ratio_equalize(i_fst_q, i_fsc_n, m_fs_fg, sigma=11.0, lo_clamp=0.76, hi_clamp=1.35)
    i_fss_eq = spatial_ratio_equalize(i_fss_q, i_fsc_n, m_fs_fg, sigma=11.0, lo_clamp=0.76, hi_clamp=1.35)
    hf_fst_eq = hf_fst_n * sc_fst
    hf_fss_eq = hf_fss_n * sc_fss
    print(f"  FS quantile HF scales: TRA={sc_fst:.3f}, SAG={sc_fss:.3f}")

    # Pure real 3-plane anisotropic low-pass FS base + exact native 2D in-plane high-freq detail
    # NO column extrusion! Only real acquired clinical anatomy weighted smoothly.
    w_fsc_s = w_fsc ** 1.15
    w_fst_s = w_fst ** 1.15
    w_fss_s = w_fss ** 1.15
    w_fs_sum = 1.25 * w_fsc_s + 1.10 * w_fst_s + 1.20 * w_fss_s
    has_fs = w_fs_sum > 1e-3
    fs_lp = np.where(
        has_fs,
        (
            1.25 * w_fsc_s * compute_aniso_lp(i_fsc_n, n_fsc, base_sig=2.0)
            + 1.10 * w_fst_s * compute_aniso_lp(i_fst_eq, n_fst, base_sig=2.0)
            + 1.20 * w_fss_s * compute_aniso_lp(i_fss_eq, n_fss, base_sig=2.0)
        )
        / np.maximum(w_fs_sum, 1e-3),
        0.0,
    )
    # Soft outer fade only where total slab weight tapers near zero (eliminates crisp cross-box lines)
    fs_conf = np.clip(w_fs_sum / 0.55, 0.0, 1.0)
    w_hf_fs = np.maximum(0.85, 1.20 * w_fsc_s + 1.05 * w_fst_s + 1.15 * w_fss_s)
    fs_hf = (1.20 * w_fsc_s * hf_fsc_n + 1.05 * w_fst_s * hf_fst_eq + 1.15 * w_fss_s * hf_fss_eq) / w_hf_fs
    fs_raw = np.clip((fs_lp + 0.96 * fs_hf) * fs_conf, 0.0, 1.25)
    fs_3d = v5.norm_01(fs_raw, 0.5, 99.5, fg_only=True)
    # Subtle bias-field flattening for uniform deep-medial vs lateral-deltoid brightness
    fs_3d = smooth_coil_equalize(fs_3d, fs_3d > 0.08, sigma_mm=34.0, sp=sp, lo=0.82, hi=1.30)

    # --- Non-FS T1 base: true spin-echo T1_COR contrast anchored across the entire 3D volume ---
    i_t1c_n, hf_t1c_n = scale_norm(i_t1c, hf_t1c, core_t1, lo_p=0.6, hi_p=99.2)
    i_t1t_n, hf_t1t_n = scale_norm(i_t1t, hf_t1t, core_t1, lo_p=0.6, hi_p=99.2)

    # Also build soft bias-equalized COR T1 & COR PD FS for clean two-tissue matching
    m_t1_fg = core_t1 & (i_t1c_n > 0.03) & (i_t1t_n > 0.03)
    i_t1t_q, sc_t1t, _ = quantile_match(i_t1t_n, i_t1c_n, m_t1_fg)
    # Tighter low-frequency equalization matches 3D FLASH muscle/marrow shading to 2D T1 TSE!
    i_t1t_eq = spatial_ratio_equalize(i_t1t_q, i_t1c_n, m_t1_fg, sigma=8.5, lo_clamp=0.58, hi_clamp=1.55)
    hf_t1t_eq = hf_t1t_n * sc_t1t
    print(f"  T1 TRA->COR quantile HF scale: {sc_t1t:.3f}")

    # Build a spin-echo-T1-calibrated fallback from voxel-aligned T1_COR <-> PD_FS_COR
    # so areas outside T1_COR & T1_3D_TRA (covered by PD_FS_SAG) keep identical dark-muscle T1 look!
    t1_from_fs = match_t1_from_aligned_fs(
        i_t1c_n,
        i_fsc_n,
        fs_3d,
        fg_mask=(w_t1c > 0.65) & (w_fsc > 0.65),
    )

    # Fuse T1_COR (highest weight — true spin-echo T1!) + equalized T1_3D_TRA (3D 2.5mm axial!)
    # Smoothly transition to t1_from_fs ONLY where both T1_COR and T1_3D_TRA fade out
    w_t1c_s = w_t1c ** 1.15
    w_t1t_s = w_t1t ** 1.15
    w_t1_sum = 1.65 * w_t1c_s + 0.95 * w_t1t_s
    t1_lp_real = np.where(
        w_t1_sum > 1e-3,
        (
            1.65 * w_t1c_s * compute_aniso_lp(i_t1c_n, n_t1c, base_sig=1.8)
            + 0.95 * w_t1t_s * compute_aniso_lp(i_t1t_eq, n_t1t, base_sig=1.8)
        )
        / np.maximum(w_t1_sum, 1e-3),
        t1_from_fs,
    )
    # Very wide smooth blend weight so there is ZERO horizontal band where T1_3D_TRA ends
    w_use_real = gaussian_filter(np.clip(w_t1_sum / 0.85, 0.0, 1.0), sigma=2.8)
    t1_lp = w_use_real * t1_lp_real + (1.0 - w_use_real) * t1_from_fs

    # Crisp 2D in-plane high-frequency detail from T1_COR, T1_3D_TRA, and PD_FS_SAG
    w_hf_t1 = np.maximum(0.90, 1.55 * w_t1c_s + 0.95 * w_t1t_s + 0.50 * w_fss_s)
    t1_hf = (1.55 * w_t1c_s * hf_t1c_n + 0.95 * w_t1t_s * hf_t1t_eq + 0.50 * w_fss_s * hf_fss_eq) / w_hf_t1
    t1_raw = np.clip((t1_lp + 0.92 * t1_hf) * fs_conf, 0.0, 1.25)

    # 3D Exterior-Air Dome Masking (pure black air on L/P/A/S, lung preserved medially)
    exterior_air = compute_exterior_air_dome(fs_3d, t1_raw)
    w_fs_raw_union = np.clip(w_fsc + w_fst + w_fss, 0.0, 1.0)
    body_hull = build_torso_body_hull(exterior_air, w_fst, w_fs_raw_union)
    print(
        f"  Exterior air frac={exterior_air.mean():.3f}, "
        f"real body frac={((~exterior_air) & (w_fs_raw_union > 0.18)).mean():.3f}, "
        f"body hull frac={body_hull.mean():.3f}"
    )

    # Normalize real signal before harmonic continuation of inferomedial/posteromedial corners
    # Keep raw un-attenuated values inside valid slabs so harmonic fill never anchors to a darkened taper ring
    fg_real = (~exterior_air).astype(np.float32)
    fs_unatt = v5.norm_01(np.clip(fs_lp + 0.96 * fs_hf, 0.0, 1.25) * fg_real, 0.5, 99.5, fg_only=True)
    fs_unatt = smooth_coil_equalize(fs_unatt, (fs_unatt > 0.08) & (w_fs_sum > 0.35), sigma_mm=34.0, sp=sp, lo=0.82, hi=1.30)
    t1_unatt = v5.norm_01(np.clip(t1_lp + 0.92 * t1_hf, 0.0, 1.25) * fg_real, 0.5, 99.6, fg_only=True)

    # Band-passed zero-mean 3D tissue micro-texture (deterministic RNG) for subtle filled-corner grain
    rng = np.random.default_rng(20261229)
    noise = rng.standard_normal(shape, dtype=np.float32)
    micro_tex = gaussian_filter(noise, sigma=1.1) - gaussian_filter(noise, sigma=3.5)
    mt_std = float(np.std(micro_tex)) + 1e-6
    micro_tex = (micro_tex / mt_std).astype(np.float32)

    # Confidence maps: start smooth diffusion well inside solid slab interior (w > 0.45) so slab tapers vanish completely
    conf_fs = np.clip((w_fs_sum - 0.45) / 0.55, 0.0, 1.0)
    conf_t1 = np.clip((w_t1_sum + 0.55 * w_fss_s - 0.45) / 0.55, 0.0, 1.0)
    print(f"  Running 3D Neumann harmonic fill in hull (missing fs frac={((conf_fs < 0.99) & body_hull).mean():.3f}, t1 frac={((conf_t1 < 0.99) & body_hull).mean():.3f})...")
    fs_3d = harmonic_fill_in_hull(fs_unatt, conf_fs, body_hull, micro_tex)
    t1_3d = harmonic_fill_in_hull(t1_unatt, conf_t1, body_hull, micro_tex)

    # Final soft foreground mask from polished hull (pure 0 outside body & air faces)
    fg = np.clip(gaussian_filter(body_hull.astype(np.float32), sigma=0.75) * 1.35, 0.0, 1.0).astype(np.float32)
    t1_3d = v5.norm_01(t1_3d * fg, 0.5, 99.6, fg_only=True) * fg
    fs_3d = v5.norm_01(fs_3d * fg, 0.5, 99.6, fg_only=True) * fg

    # Derive balanced clinical PD and T2 FSE preserving trabeculae, labrum, tendons & fluid
    adipose_diff = np.clip(t1_3d - fs_3d, 0.0, 1.0)
    deep_inner = binary_erosion(fg > 0.7, iterations=4).astype(np.float32)
    w_fluid = (
        v5.smoothstep(0.55, 0.84, fs_3d)
        * (1.0 - v5.smoothstep(0.20, 0.44, adipose_diff))
        * deep_inner
    )
    w_adipose = v5.smoothstep(0.22, 0.50, adipose_diff) * (fg > 0.5).astype(np.float32)
    w_muscle = v5.smoothstep(0.18, 0.44, fs_3d) * (1.0 - w_fluid) * (1.0 - w_adipose)

    # PD: crisp balanced MSK workhorse (bright-intermediate marrow/fat, clear rotator cuff/labrum/cartilage)
    pd_raw = np.clip(0.52 * t1_3d + 0.52 * fs_3d + 0.08 * w_fluid, 0.0, 1.15)
    pd_3d = v5.norm_01(pd_raw * fg, 0.5, 99.6, fg_only=True) * fg

    # T2 FSE: gleaming joint/bursal fluid, intermediate-bright FSE marrow/fat, darker muscle
    t2_raw = np.clip(0.48 * t1_3d + 0.48 * fs_3d + 0.38 * w_fluid - 0.08 * w_muscle, 0.0, 1.18)
    t2_3d = v5.norm_01(t2_raw * fg, 0.5, 99.6, fg_only=True) * fg

    # STIR: authentic multi-planar fat-suppressed PD/STIR
    stir_3d = np.clip(fs_3d * 0.96 + 0.05 * t1_3d * (1.0 - w_adipose), 0.0, 0.99) * fg

    # Border clipping check (lateral x=0, posterior y=0, anterior y=ny-1, superior z=nz-1 should be 0.0)
    bmask = fg > 0.5
    stats = {
        "border_fg": {
            "L_lat_x0": round(float(bmask[2, :, :].mean()), 4),
            "R_med_xmax": round(float(bmask[-3, :, :].mean()), 4),
            "P_y0": round(float(bmask[:, 2, :].mean()), 4),
            "A_ymax": round(float(bmask[:, -3, :].mean()), 4),
            "I_z0": round(float(bmask[:, :, 2].mean()), 4),
            "S_zmax": round(float(bmask[:, :, -3].mean()), 4),
        },
        "shape": list(shape),
        "spacing": [sp, sp, sp],
        "extent_mm": [round(shape[i] * sp, 1) for i in range(3)],
        "ctr_old": np.round(ctr_arr, 1).tolist(),
        "ctr_shift_new": list(ctr_shift_new),
        "theta_deg": theta_deg,
    }
    print("  Border fg fractions:", stats["border_fg"])
    vols = {
        "T1": t1_3d.astype(np.float32),
        "T2": t2_3d.astype(np.float32),
        "PD": pd_3d.astype(np.float32),
        "STIR": stir_3d.astype(np.float32),
    }
    return vols, (sp, sp, sp), stats


def _slice_to_pil(sl: np.ndarray, lo: float, hi: float, size: int) -> Image.Image:
    u8 = np.clip((sl - lo) / max(hi - lo, 1e-4) * 255.0, 0, 255).astype(np.uint8)
    im = Image.fromarray(u8, "L")
    w, h = im.size
    sc = size / max(w, h)
    nw, nh = max(4, int(round(w * sc))), max(4, int(round(h * sc)))
    im = im.resize((nw, nh), Image.BILINEAR)
    box = Image.new("L", (size, size), 6)
    box.paste(im, ((size - nw) // 2, (size - nh) // 2))
    return box.convert("RGB")


def _auto_wl_01(arr: np.ndarray) -> Tuple[float, float]:
    vals = arr[arr > 0.025]
    if vals.size < 100:
        return 0.0, 1.0
    lo = float(np.percentile(vals, 1.5))
    hi = float(np.percentile(vals, 99.1))
    return max(0.0, lo * 0.55), min(1.0, hi * 1.03)


def _orient_slices(vol: np.ndarray, ix: int, iy: int, iz: int) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
    # Radiological convention matching K-Space Studio RAS+ viewports:
    #   Sagittal: Anterior (+Y) left, Superior (+Z) top  -> vol[ix, ::-1, ::-1].T
    #   Coronal:  Right (+X) left, Superior (+Z) top     -> vol[::-1, iy, ::-1].T
    #   Axial:    Right (+X) left, Anterior (+Y) top     -> vol[::-1, ::-1, iz].T
    sag = vol[ix, ::-1, ::-1].T
    cor = vol[::-1, iy, ::-1].T
    ax = vol[::-1, ::-1, iz].T
    return sag, cor, ax


def load_font(size: int) -> ImageFont.ImageFont:
    for p in ("C:/Windows/Fonts/segoeui.ttf", "C:/Windows/Fonts/arial.ttf", "arial.ttf"):
        try:
            return ImageFont.truetype(p, size)
        except Exception:
            pass
    return ImageFont.load_default()


def load_font_bold(size: int) -> ImageFont.ImageFont:
    for p in ("C:/Windows/Fonts/segoeuib.ttf", "C:/Windows/Fonts/arialbd.ttf", "arialbd.ttf"):
        try:
            return ImageFont.truetype(p, size)
        except Exception:
            pass
    return load_font(size)


def render_audit_sheet(vols: Dict[str, np.ndarray], spacing: Tuple[float, float, float]) -> Path:
    """5 slice positions (25%, 38%, 50%, 62%, 75%) across Sag, Cor, Ax for T1 and STIR."""
    nx, ny, nz = vols["T1"].shape
    fracs = [0.25, 0.38, 0.50, 0.62, 0.75]
    cell = 200
    lh = 84
    hh = 44
    gap = 4
    rows = [("T1", p) for p in ("Sag", "Cor", "Ax")] + [("STIR", p) for p in ("Sag", "Cor", "Ax")]
    W = lh + len(fracs) * (cell + gap) + 10
    H = hh + len(rows) * (cell + gap) + 10
    sheet = Image.new("RGB", (W, H), (11, 15, 23))
    draw = ImageDraw.Draw(sheet)
    fb = load_font_bold(16)
    fs = load_font(12)
    draw.text(
        (14, 12),
        f"V6 SHOULDER MULTI-SLICE SEAM AUDIT  |  {nx}x{ny}x{nz} @ {spacing[0]:.2f} mm iso  ({nx*spacing[0]:.1f}x{ny*spacing[1]:.1f}x{nz*spacing[2]:.1f} mm)",
        fill=(245, 198, 90),
        font=fb,
    )
    for ci, f in enumerate(fracs):
        draw.text((lh + ci * (cell + gap) + cell // 2 - 22, 30), f"{int(f*100)}%", fill=(110, 225, 255), font=fs)

    wl_cache = {c: _auto_wl_01(vols[c]) for c in ("T1", "STIR")}
    for ri, (cname, plane) in enumerate(rows):
        y0 = hh + ri * (cell + gap)
        lo, hi = wl_cache[cname]
        draw.text((12, y0 + cell // 2 - 12), cname, fill=(110, 225, 255) if cname == "T1" else (245, 198, 90), font=fb)
        draw.text((12, y0 + cell // 2 + 8), plane, fill=(190, 200, 215), font=fs)
        arr = vols[cname]
        for ci, f in enumerate(fracs):
            if plane == "Sag":
                ix = int(round((nx - 1) * f))
                sl = arr[ix, ::-1, ::-1].T
                idx_lbl = f"x={ix}"
            elif plane == "Cor":
                iy = int(round((ny - 1) * f))
                sl = arr[::-1, iy, ::-1].T
                idx_lbl = f"y={iy}"
            else:
                iz = int(round((nz - 1) * f))
                sl = arr[::-1, ::-1, iz].T
                idx_lbl = f"z={iz}"
            tile = _slice_to_pil(sl, lo, hi, cell)
            td = ImageDraw.Draw(tile)
            td.text((6, 4), idx_lbl, fill=(245, 198, 90), font=fs)
            sheet.paste(tile, (lh + ci * (cell + gap), y0))

    out = SCRATCH_DIR / "audit_v6_shoulder_slices.png"
    sheet.save(out)
    print(f"  [audit] Saved {out}")
    return out


def render_user_preview(
    vols: Dict[str, np.ndarray],
    spacing: Tuple[float, float, float],
    stats: dict,
    slice_ix: int | None = None,
    slice_iy: int | None = None,
    slice_iz: int | None = None,
    applied: bool = False,
) -> Path:
    """Clean, high-resolution dark-console preview sheet."""
    nx, ny, nz = vols["T1"].shape
    # Match [0,0,0] scout center (50%, 50%, 53%) showing humeral head, glenoid, supraspinatus & shaft
    ix = slice_ix if slice_ix is not None else nx // 2
    iy = slice_iy if slice_iy is not None else ny // 2
    iz = slice_iz if slice_iz is not None else int(round(nz * 0.53))

    ext_x, ext_y, ext_z = stats["extent_mm"]
    cell = 310
    lh = 170
    hh = 94
    col_hh = 30
    gap = 8
    pad = 16
    contrasts = [
        ("T1", "T1 SE / 3D", "Bright marrow & fat, crisp trabeculae"),
        ("PD", "PD FSE", "Balanced MSK & cuff detail"),
        ("T2", "T2 FSE", "Bright fluid, intermediate marrow"),
        ("STIR", "STIR / PD FS", "Fat-suppressed, native 3-plane FS"),
    ]
    W = pad + lh + 3 * cell + 2 * gap + pad
    H = hh + col_hh + len(contrasts) * cell + (len(contrasts) - 1) * gap + pad + 26

    img = Image.new("RGB", (W, H), (11, 15, 23))
    draw = ImageDraw.Draw(img)
    f_title = load_font_bold(22)
    f_sub = load_font(14)
    f_col = load_font_bold(15)
    f_lbl = load_font_bold(18)
    f_sm = load_font(13)
    f_tag = load_font_bold(12)

    # Header bar
    draw.rectangle([(0, 0), (W, hh - 6)], fill=(17, 24, 39))
    draw.line([(0, hh - 6), (W, hh - 6)], fill=(38, 52, 74), width=2)
    draw.text(
        (pad, 14),
        "PROPOSED SINGLE-PATIENT 3D SHOULDER MRI  (yanni-ma/MRI-shoulder 5-Series Fusion)",
        fill=(245, 198, 90),
        font=f_title,
    )
    draw.text(
        (pad, 44),
        f"Grid: {nx}×{ny}×{nz} @ {spacing[0]:.2f} mm iso   |   FOV: {ext_x:.0f} mm (R-L) × {ext_y:.0f} mm (A-P) × {ext_z:.0f} mm (S-I)   |   "
        "Zero lung saturation band   |   Same patient (all 5 series share FrameOfReferenceUID)",
        fill=(186, 204, 224),
        font=f_sub,
    )
    draw.text(
        (pad, 65),
        f"vs. Current s0452 (97 mm S-I, lung sat band)  &  s0119 (74 mm A-P narrow)  ->  +{ext_z-97:.0f} mm inferior vs. current  &  +{ext_y-74:.0f} mm A-P vs. s0119",
        fill=(103, 232, 249),
        font=f_sm,
    )

    # Column headers
    headers = [
        ("SAGITTAL", "A ← → P  |  S ↑ ↓ I"),
        ("CORONAL", "R ← → L  |  S ↑ ↓ I"),
        ("AXIAL", "R ← → L  |  A ↑ ↓ P"),
    ]
    for ci, (ht, hs) in enumerate(headers):
        x0 = pad + lh + ci * (cell + gap)
        draw.text((x0 + cell // 2 - 44, hh + 2), ht, fill=(245, 198, 90), font=f_col)
        draw.text((x0 + cell // 2 - 58, hh + 17), hs, fill=(148, 163, 184), font=load_font(11))

    y_start = hh + col_hh + 6
    for ri, (cname, ctitle, cdesc) in enumerate(contrasts):
        y0 = y_start + ri * (cell + gap)
        arr = vols[cname]
        lo, hi = _auto_wl_01(arr)
        sag, cor, ax = _orient_slices(arr, ix, iy, iz)

        # Left label block
        draw.rounded_rectangle([(pad, y0), (pad + lh - 10, y0 + cell)], radius=8, fill=(17, 24, 39), outline=(38, 52, 74))
        draw.text((pad + 14, y0 + cell // 2 - 32), ctitle, fill=(103, 232, 249), font=f_lbl)
        for li, line in enumerate(textwrap.wrap(cdesc, width=20)[:3]):
            draw.text((pad + 14, y0 + cell // 2 - 4 + li * 17), line, fill=(195, 208, 224), font=f_sm)

        marker_sets = [("A", "P", "S", "I"), ("R", "L", "S", "I"), ("R", "L", "A", "P")]
        for ci, (sl, (mL, mR, mT, mB)) in enumerate(zip((sag, cor, ax), marker_sets)):
            x0 = pad + lh + ci * (cell + gap)
            tile = _slice_to_pil(sl, lo, hi, cell)
            td = ImageDraw.Draw(tile)
            td.rectangle([(0, 0), (cell - 1, cell - 1)], outline=(50, 68, 92), width=1)
            td.text((6, cell // 2 - 7), mL, fill=(103, 232, 249), font=f_tag)
            td.text((cell - 14, cell // 2 - 7), mR, fill=(103, 232, 249), font=f_tag)
            td.text((cell // 2 - 4, 4), mT, fill=(103, 232, 249), font=f_tag)
            td.text((cell // 2 - 4, cell - 18), mB, fill=(103, 232, 249), font=f_tag)
            img.paste(tile, (x0, y0))

    footer_txt = (
        "POLISHED & INSTALLED into public/volumes/shoulder/ (index.json v7) — Local preview ready at http://127.0.0.1:5173/"
        if applied
        else "POLISHED PREVIEW — Pure-black air dome + Neumann harmonic inferomedial torso fill. Pending final install."
    )
    draw.text(
        (pad, H - 22),
        footer_txt,
        fill=(110, 231, 183) if applied else (148, 163, 184),
        font=f_sm,
    )

    out = ARTIFACT_DIR / "shoulder_v6_preview.png"
    img.save(out)
    print(f"  [preview] Saved {out}")
    return out


def apply_to_public(vols: Dict[str, np.ndarray], spacing: Tuple[float, float, float]) -> None:
    manifest = v5.write_region_bundle(
        "shoulder",
        "Shoulder",
        spacing,
        vols,
        default_fov_mm=175,
        default_fov_read_mm=175,
        default_fov_phase_mm=175,
        source_attribution=(
            "Single-patient 5-series clinical Siemens left-shoulder MRI (yanni-ma/MRI-shoulder: "
            "Cor T1 TSE + Cor PD FS + 3D Ax T1 FLASH + Ax PD FS + Sag PD FS) fused at 0.80 mm isotropic"
        ),
        fixed_01=True,
    )
    v5.render_verify_sheet("shoulder", spacing, vols, manifest["defaultWindowLevel"])
    idx_path = OUT_DIR / "index.json"
    if idx_path.exists():
        idx = json.loads(idx_path.read_text(encoding="utf-8"))
        idx.setdefault("regions", {})["shoulder"] = manifest
        total_mb = sum(
            sum(float(sz) for sz in r.get("sizesMb", {}).values())
            for r in idx["regions"].values()
        )
        idx["totalSizeMb"] = round(total_mb, 2)
        idx["version"] = 7
        idx_path.write_text(json.dumps(idx, indent=2), encoding="utf-8")
        print(f"  Updated {idx_path} -> version {idx['version']}, totalSizeMb={idx['totalSizeMb']}")


def main() -> None:
    parser = argparse.ArgumentParser(description="Build v6 single-patient 3D shoulder MRI")
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--preview-only", action="store_true", help="Only render preview/audit PNGs (default)")
    group.add_argument("--apply", action="store_true", help="Write volumes into public/volumes/shoulder/")
    parser.add_argument("--sx", type=float, default=-15.0)
    parser.add_argument("--sy", type=float, default=5.0)
    parser.add_argument("--sz", type=float, default=4.0)
    parser.add_argument("--theta", type=float, default=24.0)
    parser.add_argument("--ix", type=int, default=None)
    parser.add_argument("--iy", type=int, default=None)
    parser.add_argument("--iz", type=int, default=None)
    args = parser.parse_args()

    vols, spacing, stats = build_shoulder_volumes(
        ctr_shift_new=(args.sx, args.sy, args.sz),
        theta_deg=args.theta,
    )
    render_audit_sheet(vols, spacing)
    render_user_preview(
        vols,
        spacing,
        stats,
        slice_ix=args.ix,
        slice_iy=args.iy,
        slice_iz=args.iz,
        applied=args.apply,
    )

    if args.apply:
        apply_to_public(vols, spacing)
    else:
        print("\n[PREVIEW ONLY] Did NOT modify public/volumes/shoulder/ or public/volumes/index.json.")


if __name__ == "__main__":
    main()
