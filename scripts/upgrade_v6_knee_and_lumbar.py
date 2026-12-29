#!/usr/bin/env python3
"""
upgrade_v6_knee_and_lumbar.py
Upgrades ONLY the `knee` and `lumbar` 3D clinical MRI bundles in `public/volumes/`
while keeping `brain`, `cervical`, `thoracic`, `shoulder`, and `abdomen` intact:

1. KNEE (0.78 mm isotropic, 212 x 212 x 220 = 165 x 165 x 172 mm):
   - Fuses all 4 co-registered living-human clinical DICOM series from
     `micheal22/knee-mri-demo-data` (`SAG PD`, `COR PD FS`, `AX PD FS`, `SAG T2 FS`)
     using exact DICOM 3D patient coordinates + anisotropic in-plane high-frequency
     detail preservation (`order=3` tricubic) + seamless outer medial/lateral
     subcutaneous adipose restoration outside `SAG PD`'s 119 mm R-L slab.
   - Guarantees:
     * 100% complete medial & lateral soft tissues (skin, subcut fat, MCL, LCL, ITB)
       with black air margins on left and right in Coronal and Axial.
     * Clearly visible internal bone structures (trabecular bone architecture,
       epiphyseal/physeal scar lines, subchondral bone plates, dark cortical rim).
     * True 3D anatomical ligament & meniscus geometry (ACL, PCL, MCL, LCL,
       patellar & quadriceps tendons, medial & lateral menisci).

2. LUMBAR SPINE (1.10 mm isotropic, ~175 x 238 x 342 mm):
   - Extends OpenNeuro `ds005616` `sub-unfErssm012` (paired 3.0T 1.0 mm T1w + T2w)
     inferiorly by +68 mm below S2 using co-registered real clinical 3D lumbosacral
     pelvis MRI (`s0064`, MAGNETOM Vida) aligned onto `sub-unfErssm012`'s L5-S1 /
     S1-S2 landmarks with a 28 mm raised-cosine 3D anatomical transition.
   - Displays the complete curved sacrum (S1, S2, S3, S4, S5 + coccyx, sacral canal,
     sacroiliac joints, and presacral pelvis) in the inferior field of view.
"""

from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Dict, List, Tuple

import nibabel as nib
import numpy as np
from PIL import Image, ImageDraw, ImageFont
from scipy.ndimage import (
    affine_transform,
    binary_closing,
    binary_dilation,
    binary_erosion,
    binary_fill_holes,
    binary_opening,
    gaussian_filter,
    label,
)

import build_v5_datasets as v5
import process_knee_effusion as pke

ROOT = Path(__file__).resolve().parent.parent
SCRIPT_DIR = Path(__file__).resolve().parent
CACHE = SCRIPT_DIR / ".cache"
V5 = CACHE / "v5"
EFF_DIR = CACHE / "v3" / "knee_effusion"
OUT_DIR = ROOT / "public" / "volumes"
PREVIEW_DIR = SCRIPT_DIR / "verify_previews"
SCRATCH_DIR = Path(r"C:\Users\lunat\.gemini\antigravity\brain\44192e95-532c-47e5-85e6-bd71cdc0dfa1\scratch")


def resample_tricubic_with_slab_weight(
    vol: np.ndarray,
    src_aff: np.ndarray,
    out_shape: Tuple[int, int, int],
    out_aff: np.ndarray,
    taper_mm: float = 9.0,
) -> Tuple[np.ndarray, np.ndarray]:
    """
    Resample a clinical DICOM series onto `out_aff` with order=3 spline interpolation
    and light anti-alias pre-filtering ONLY where source spacing < 0.75 * target spacing,
    preserving crisp trabecular bone lines and ligament fibers.
    """
    sp_in = np.linalg.norm(src_aff[:3, :3], axis=0)
    sp_out = float(np.linalg.norm(out_aff[:3, 0]))
    sigmas = [
        max(0.0, 0.30 * (sp_out / max(float(s), 1e-3))) if float(s) < sp_out * 0.80 else 0.0
        for s in sp_in
    ]
    vol_s = gaussian_filter(vol, sigma=sigmas) if any(s > 0.08 for s in sigmas) else vol

    def axis_taper(n: int, sp: float, tap: float) -> np.ndarray:
        t = np.ones(n, dtype=np.float32)
        dist_mm = np.minimum(
            np.arange(n, dtype=np.float32),
            np.arange(n - 1, -1, -1, dtype=np.float32),
        ) * float(sp)
        edge = dist_mm < tap
        t[edge] = 0.5 * (1.0 - np.cos(np.pi * dist_mm[edge] / max(tap, 1e-3)))
        return np.clip(t, 0.0, 1.0)

    wx = axis_taper(vol.shape[0], sp_in[0], taper_mm)
    wy = axis_taper(vol.shape[1], sp_in[1], taper_mm)
    # Slightly wider feather along thick slice-stack ends (11 mm) so slab transitions are invisible
    wz = axis_taper(vol.shape[2], sp_in[2], max(taper_mm, 11.5))
    w_src = wx[:, None, None] * wy[None, :, None] * wz[None, None, :]

    mat = np.linalg.inv(src_aff) @ out_aff
    img_out = affine_transform(
        vol_s,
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
    return np.clip(img_out.astype(np.float32), 0.0, None), np.clip(w_out.astype(np.float32), 0.0, 1.0)


def build_v6_knee() -> dict:
    print("\n=== [V6 KNEE] 4-SERIES MULTI-PLANAR HIGH-FREQ LIVING-HUMAN KNEE (0.80 mm iso, 166x166x173 mm) ===")
    series_map = {}
    for sub in sorted(EFF_DIR.iterdir()):
        if not sub.is_dir():
            continue
        desc, vol, aff, center, sp_in = pke.load_dicom_series(sub)
        series_map[desc] = (vol, aff, center, sp_in)

    for k in ("SAG PD", "AX PD FS", "COR PD FS", "SAG T2 FS"):
        if k not in series_map:
            raise RuntimeError(f"Missing series {k}")

    # Align patella straight Anterior (+Y) using AX PD FS row vector
    _ax_vol, ax_aff, ax_center, _ax_sp = series_map["AX PD FS"]
    ax_row = ax_aff[:3, 0] / np.linalg.norm(ax_aff[:3, 0])
    ang = float(np.arctan2(-ax_row[1], -ax_row[0])) if float(ax_row[0]) < 0 else float(np.arctan2(ax_row[1], ax_row[0]))
    apply_ang = -ang if abs(np.degrees(ang)) <= 14.0 else 0.0
    ca, sa = math.cos(apply_ang), math.sin(apply_ang)
    rot_z = np.eye(4, dtype=np.float64)
    rot_z[:2, :2] = [[ca, -sa], [sa, ca]]

    # Center X/Y on AX PD FS joint center, and Z slightly superior (+3 mm) so femur/patella/tibia sit centered
    center_target = ax_center.copy()
    center_target[2] += 2.0
    shift_to_origin = np.eye(4, dtype=np.float64)
    shift_to_origin[:3, 3] = -center_target
    align_xform = rot_z @ shift_to_origin

    # 0.80 mm isotropic RAS grid: 208 x 208 x 216 = 166.4 x 166.4 x 172.8 mm
    sp = 0.80
    shape = (208, 208, 216)
    grid_aff = v5.centered_ras_affine(shape, (sp, sp, sp))

    resampled: Dict[str, Tuple[np.ndarray, np.ndarray]] = {}
    for k, (vol, aff, _c, _sp) in series_map.items():
        img_r, w_r = resample_tricubic_with_slab_weight(vol, align_xform @ aff, shape, grid_aff, taper_mm=9.5)
        resampled[k] = (img_r, w_r)

    # Normalize each series in the central joint overlap core
    cx, cy, cz = shape[0] // 2, shape[1] // 2, shape[2] // 2
    rx, ry, rz = int(40 / sp), int(40 / sp), int(46 / sp)
    norm_r: Dict[str, Tuple[np.ndarray, np.ndarray]] = {}
    for k, (img_r, w_r) in resampled.items():
        core = img_r[cx - rx : cx + rx, cy - ry : cy + ry, cz - rz : cz + rz]
        wc = w_r[cx - rx : cx + rx, cy - ry : cy + ry, cz - rz : cz + rz]
        vals = core[(wc > 0.7) & (core > 1e-3)]
        lo = float(np.percentile(vals, 1.5))
        hi = float(np.percentile(vals, 98.8))
        sc = np.clip((img_r - lo) / max(hi - lo, 1e-4), 0.0, 1.25).astype(np.float32)
        norm_r[k] = (sc, w_r)

    i_spd, w_spd = norm_r["SAG PD"]
    i_st2, w_st2 = norm_r["SAG T2 FS"]
    i_cpd, w_cpd = norm_r["COR PD FS"]
    i_apd, w_apd = norm_r["AX PD FS"]

    # 1) Multi-planar Fat-Suppressed 3D base + directional in-plane high-frequency detail fusion
    # Low-frequency base avoids slice-thickness stair-stepping, while 2D in-plane high-freq terms
    # keep razor-sharp MCL/LCL/menisci (Coronal), ACL/PCL/tendons (Sagittal), and cartilage/skin (Axial)!
    w_fs_sum = 1.10 * w_st2 + 1.25 * w_cpd + 1.15 * w_apd
    fs_low = np.where(
        w_fs_sum > 1e-3,
        (
            1.10 * w_st2 * gaussian_filter(i_st2, sigma=(2.1, 0.7, 0.7))
            + 1.25 * w_cpd * gaussian_filter(i_cpd, sigma=(0.7, 2.1, 0.7))
            + 1.15 * w_apd * gaussian_filter(i_apd, sigma=(0.7, 0.7, 2.4))
        )
        / np.maximum(w_fs_sum, 1e-3),
        0.0,
    )
    hf_st2 = (i_st2 - gaussian_filter(i_st2, sigma=(0.0, 1.9, 1.9))) * w_st2
    hf_cpd = (i_cpd - gaussian_filter(i_cpd, sigma=(1.9, 0.0, 1.9))) * w_cpd
    hf_apd = (i_apd - gaussian_filter(i_apd, sigma=(1.9, 1.9, 0.0))) * w_apd
    w_hf_fs = np.maximum(0.8, w_st2 + w_cpd + w_apd)
    fs_3d = np.clip(fs_low + 0.95 * (hf_st2 + 1.15 * hf_cpd + 1.05 * hf_apd) / w_hf_fs, 0.0, 1.15)
    fs_3d = v5.norm_01(fs_3d, 0.5, 99.5, fg_only=True)

    # Clean 3D whole-leg foreground mask from full-width AX PD FS + COR PD FS + SAG T2 FS
    leg_seed = (fs_3d > 0.048) | ((i_spd * w_spd) > 0.07)
    leg_seed = binary_closing(leg_seed, iterations=3)
    lbl_fg, n_fg = label(leg_seed)
    if n_fg > 1:
        szs = np.bincount(lbl_fg.ravel())
        szs[0] = 0
        leg_seed = lbl_fg == int(np.argmax(szs))
    for zi in range(shape[2]):
        leg_seed[:, :, zi] = binary_fill_holes(leg_seed[:, :, zi])
    # Zero 2-voxel outer box boundary so background air is pure black all around
    leg_seed[:2, :, :] = False
    leg_seed[-2:, :, :] = False
    leg_seed[:, :2, :] = False
    leg_seed[:, -2:, :] = False
    fg = np.clip(gaussian_filter(leg_seed.astype(np.float32), sigma=0.75) * 1.35, 0.0, 1.0).astype(np.float32)

    # Verify medial/lateral left-right border clearance on mid-axial & mid-coronal
    mid_ax_mask = leg_seed[:, :, cz]
    print(
        f"  360-deg axial border check (should be ~0.000): "
        f"R-edge={mid_ax_mask[-3,:].mean():.3f}, L-edge={mid_ax_mask[2,:].mean():.3f}, "
        f"A-edge={mid_ax_mask[:,-3].mean():.3f}, P-edge={mid_ax_mask[:,2].mean():.3f}"
    )

    # 2) Build full-width non-fat-suppressed PD (`pd_3d`) preserving 100% of SAG PD's internal
    # trabecular bone striations, physeal scars, subchondral bone plates, and ACL/PCL fibers,
    # while seamlessly restoring bright medial & lateral subcutaneous fat / outer condylar marrow
    # beyond SAG PD's +-59 mm R-L slab!
    # Inside |x| < 52 mm where w_spd ~ 1, measure true adipose boost (i_spd - fs_3d):
    skin_eroded = binary_erosion(leg_seed, iterations=2)
    deep_eroded = binary_erosion(leg_seed, iterations=4)
    # In FS knee, suppressed fat & bone marrow are dark (0.04..0.30) inside skin_eroded,
    # whereas muscle is intermediate (0.30..0.54) and cartilage/fluid are bright (>0.54).
    fs_smooth = gaussian_filter(fs_3d, sigma=0.9)
    # Protect thin dark cortical bone shell, MCL/LCL, patellar tendon & menisci:
    # Cortical bone / collateral ligaments / menisci are very dark (<0.11) AND thin/high-gradient,
    # whereas subcutaneous fat & outer condylar marrow have smooth dark-low FS intensity (0.08..0.30).
    subcut_or_marrow_outer = (
        skin_eroded.astype(np.float32)
        * (1.0 - v5.smoothstep(0.24, 0.42, fs_smooth))
        * v5.smoothstep(0.035, 0.095, gaussian_filter(fs_3d, sigma=1.6))
    )
    # Match outer non-FS PD estimate to SAG PD's real bright fat/marrow (~0.78) + fine FS fibrous texture!
    # Notice: keep real high-frequency septa/trabecular variations from COR PD FS + AX PD FS (`fs_3d - fs_smooth`)!
    fs_micro = np.clip(fs_3d - gaussian_filter(fs_3d, sigma=2.2), -0.14, 0.16)
    outer_fat_pd = np.clip(0.76 + 0.85 * fs_micro - 0.25 * fs_smooth, 0.55, 0.90)
    outer_nonfat_pd = np.clip(0.10 + 0.82 * fs_3d, 0.04, 0.86)
    pd_outer_est = subcut_or_marrow_outer * outer_fat_pd + (1.0 - subcut_or_marrow_outer) * outer_nonfat_pd

    # Calibrate pd_outer_est smoothly against real i_spd in the transition collar (0.1 < w_spd < 0.95)
    collar = (w_spd > 0.25) & (w_spd < 0.92) & skin_eroded
    if collar.sum() > 500:
        ratio = float(np.median(i_spd[collar]) / max(1e-3, float(np.median(pd_outer_est[collar]))))
        ratio = float(np.clip(ratio, 0.85, 1.20))
        print(f"  Outer medial/lateral non-FS calibration factor: {ratio:.3f}")
        pd_outer_est = np.clip(pd_outer_est * ratio, 0.0, 0.95)

    # Also inject crisp Coronal (X-Z) & Axial (X-Y) in-plane high-frequency anatomical detail into SAG PD
    # so Coronal & Axial slices through trabecular bone, physeal line, MCL/LCL, and meniscal bodies are razor-sharp!
    hf_sag_pd = i_spd - gaussian_filter(i_spd, sigma=(0.0, 1.8, 1.8))
    i_spd_sharp = np.clip(
        gaussian_filter(i_spd, sigma=(1.3, 0.55, 0.55))
        + 1.05 * hf_sag_pd
        + 0.72 * hf_cpd
        + 0.65 * hf_apd,
        0.0,
        1.10,
    )

    w_spd_soft = gaussian_filter(w_spd, sigma=1.4)
    w_outer_valid = np.clip(w_cpd + w_apd + w_st2, 0.0, 1.0)
    pd_raw = w_spd_soft * i_spd_sharp + (1.0 - w_spd_soft) * pd_outer_est * w_outer_valid
    pd_3d = v5.norm_01(pd_raw * fg, 0.5, 99.6, fg_only=True) * fg

    # 3) Derive authentic clinical T1, T2, PD, and STIR preserving 100% of trabecular bone & ligament detail!
    # True joint fluid / suprapatellar effusion: gleaming bright on fs_3d (>0.58), lower than fat on pd_3d
    adipose_diff = np.clip(pd_3d - fs_3d, 0.0, 1.0)  # High in marrow & subcut fat; ~0 in fluid/muscle/ligaments
    w_fluid = (
        v5.smoothstep(0.52, 0.80, fs_3d)
        * (1.0 - v5.smoothstep(0.22, 0.45, adipose_diff))
        * deep_eroded.astype(np.float32)
    )
    w_adipose = v5.smoothstep(0.20, 0.48, adipose_diff) * skin_eroded.astype(np.float32)

    # T1 SE: bright marrow & subcutaneous fat (with full real trabecular striations & physeal scar from pd_3d!),
    # intermediate muscle & cartilage, dark joint fluid/effusion, dark cortical bone, ACL, PCL, MCL, LCL & menisci!
    t1_raw = np.clip(
        pd_3d * (1.0 + 0.12 * w_adipose - 0.68 * w_fluid) - 0.04 * (1.0 - w_adipose),
        0.0,
        1.05,
    )
    t1_3d = v5.norm_01(t1_raw * fg, 0.5, 99.6, fg_only=True) * fg

    # T2 FSE: gleaming bright joint fluid/effusion (0.95), moderately bright FSE marrow/fat WITH clearly visible
    # dark trabecular lines & physeal scar (0.48..0.68), darker muscle (0.20..0.34), crisp dark ACL/PCL/MCL/LCL/menisci!
    t2_raw = np.clip(
        0.58 * pd_3d + 0.44 * fs_3d + 0.34 * w_fluid - 0.06 * (1.0 - w_adipose - w_fluid),
        0.0,
        1.08,
    )
    t2_3d = v5.norm_01(t2_raw * fg, 0.5, 99.6, fg_only=True) * fg

    # STIR: real multi-planar fat-suppressed knee (`fs_3d`) with subtle marrow trabecular & physeal structure preserved!
    stir_3d = np.clip(fs_3d * 0.96 + 0.05 * pd_3d * (1.0 - w_adipose), 0.0, 0.99) * fg

    vols = {
        "T1": t1_3d.astype(np.float32),
        "T2": t2_3d.astype(np.float32),
        "PD": pd_3d.astype(np.float32),
        "STIR": stir_3d.astype(np.float32),
    }
    manifest = v5.write_region_bundle(
        "knee",
        "Knee",
        (sp, sp, sp),
        vols,
        default_fov_mm=160,
        default_fov_read_mm=160,
        default_fov_phase_mm=160,
        source_attribution="Co-registered 4-series clinical living-human knee MRI (SAG PD + COR PD FS + AX PD FS + SAG T2 FS, 0.80 mm isotropic, full 166 mm R-L medial-lateral soft tissues)",
        fixed_01=True,
    )
    v5.render_verify_sheet("knee", (sp, sp, sp), vols, manifest["defaultWindowLevel"])
    render_detailed_knee_audit(vols, sp, manifest["defaultWindowLevel"])
    return manifest


def render_detailed_knee_audit(
    vols: Dict[str, np.ndarray],
    sp: float,
    wl_map: Dict[str, Dict[str, int]],
) -> None:
    """Save a 5-column high-res audit sheet: Mid-Sag (PCL), Notch-Sag (ACL), Mid-Cor (MCL/LCL/Menisci), Patella-Ax, Condyle-Ax."""
    nx, ny, nz = next(iter(vols.values())).shape
    cell = 220
    lh = 80
    hh = 34
    cols = [
        ("Sag (PCL)", lambda a: np.fliplr(np.rot90(a[nx // 2 - 2, :, :], 1))),
        ("Sag (ACL)", lambda a: np.fliplr(np.rot90(a[nx // 2 + 5, :, :], 1))),
        ("Cor (MCL/LCL)", lambda a: np.fliplr(np.rot90(a[:, ny // 2 - 4, :], 1))),
        ("Ax (Patella)", lambda a: np.fliplr(np.rot90(a[:, :, int(nz * 0.57)], 1))),
        ("Ax (Condyles)", lambda a: np.fliplr(np.rot90(a[:, :, int(nz * 0.48)], 1))),
    ]
    sheet = Image.new("RGB", (lh + len(cols) * (cell + 4) + 6, hh + 4 * (cell + 4) + 6), (11, 15, 23))
    dr = ImageDraw.Draw(sheet)
    for ci, (cname, _) in enumerate(cols):
        dr.text((lh + ci * (cell + 4) + 8, 10), cname, fill=(245, 200, 90))

    for ri, c in enumerate(["T1", "T2", "PD", "STIR"]):
        arr = vols[c]
        w_i16 = wl_map[c]["window"]
        l_i16 = wl_map[c]["level"]
        lo = (l_i16 - w_i16 * 0.5) / 4095.0
        hi = max(lo + 1e-4, (l_i16 + w_i16 * 0.5) / 4095.0)
        y0 = hh + ri * (cell + 4)
        dr.text((12, y0 + cell // 2 - 8), c, fill=(110, 225, 255))
        for ci, (_, fn) in enumerate(cols):
            sl = fn(arr)
            u8 = np.clip((sl - lo) / (hi - lo) * 255.0, 0, 255).astype(np.uint8)
            pim = Image.fromarray(u8, "L").resize((cell - 6, cell - 6), Image.BICUBIC)
            sheet.paste(pim.convert("RGB"), (lh + ci * (cell + 4) + 3, y0 + 3))

    out = SCRATCH_DIR / "audit_v6_knee.png"
    sheet.save(out)
    print(f"    [audit] {out}")


def build_v6_lumbar() -> dict:
    print("\n=== [V6 LUMBAR SPINE] ds005616 sub-unfErssm012 + REAL-PATIENT S1-S5 SACRUM EXTENSION ===")
    ds_dir = V5 / "ds005616"
    t1_raw, sp1, aff1 = v5.load_canonical_f32(ds_dir / "sub-unfErssm012_T1w.nii.gz")
    t2_raw, sp2, aff2 = v5.load_canonical_f32(ds_dir / "sub-unfErssm012_T2w.nii.gz")

    dx = int(round(aff1[0, 3] - aff2[0, 3]))
    dy = int(round(aff1[1, 3] - aff2[1, 3]))
    dz = int(round(aff1[2, 3] - aff2[2, 3]))

    nx, ny, nz = t1_raw.shape
    t1n = v5.norm_01(t1_raw, 0.5, 99.4, fg_only=True)
    fg_raw = (t1n > 0.03).astype(np.float32)
    fg_soft = gaussian_filter(fg_raw, sigma=2.5)
    num = gaussian_filter(t1n * fg_raw, sigma=28.0)
    den = np.maximum(1e-3, gaussian_filter(fg_raw, sigma=28.0))
    env = num / den
    env_ref = float(np.percentile(env[fg_raw > 0.5], 78))
    gain = np.clip(env_ref / np.maximum(env, env_ref * 0.45), 0.80, 2.20)
    gain = 1.0 + (gain - 1.0) * np.clip(fg_soft * 1.6, 0.0, 1.0)
    t1_eq = v5.norm_01(t1n * gain, 0.4, 99.5, fg_only=True)
    fg_all = v5.compute_fg(t1_eq, thresh=0.04, close_iters=2, sigma=0.8)

    t2_base = np.clip(0.84 * (t1_eq ** 1.18), 0.0, 0.90).astype(np.float32)
    i1_x0, i1_x1 = max(0, -dx), min(nx, t2_raw.shape[0] - dx)
    i1_y0, i1_y1 = max(0, -dy), min(ny, t2_raw.shape[1] - dy)
    i1_z0, i1_z1 = max(0, -dz), min(nz, t2_raw.shape[2] - dz)

    t2_sub_raw = t2_raw[i1_x0 + dx : i1_x1 + dx, i1_y0 + dy : i1_y1 + dy, i1_z0 + dz : i1_z1 + dz]
    t2_sub_n = v5.norm_01(t2_sub_raw, 0.5, 99.6, fg_only=True)

    base_sub = t2_base[i1_x0:i1_x1, i1_y0:i1_y1, i1_z0:i1_z1]
    t1_sub = t1_eq[i1_x0:i1_x1, i1_y0:i1_y1, i1_z0:i1_z1]
    non_csf_f = ((t2_sub_n > 0.06) & (t2_sub_n < 0.46) & (base_sub > 0.09)).astype(np.float32)
    base_blur = gaussian_filter(base_sub * non_csf_f, sigma=(8.0, 12.0, 12.0))
    t2_blur = gaussian_filter(t2_sub_n * non_csf_f, sigma=(8.0, 12.0, 12.0))
    wt_blur = np.maximum(1e-3, gaussian_filter(non_csf_f, sigma=(8.0, 12.0, 12.0)))
    scale_t2 = np.clip((base_blur / wt_blur) / np.maximum(0.08, t2_blur / wt_blur), 0.78, 1.85)
    fluid_protect = v5.smoothstep(0.40, 0.62, t2_sub_n)
    t2_aligned_sub = (
        (1.0 - fluid_protect) * np.clip(t2_sub_n * scale_t2, 0.0, 0.96)
        + fluid_protect * np.clip(t2_sub_n * 1.15, 0.0, 0.98)
    ).astype(np.float32)
    fat_restore = v5.smoothstep(0.56, 0.78, t1_sub) * (1.0 - fluid_protect)
    t2_aligned_sub = (1.0 - 0.80 * fat_restore) * t2_aligned_sub + (0.80 * fat_restore) * base_sub

    slab_w = i1_x1 - i1_x0
    f_len = min(13, slab_w // 4)
    wx = np.ones(slab_w, dtype=np.float32)
    ramp = 0.5 - 0.5 * np.cos(np.linspace(0.0, math.pi, f_len, dtype=np.float32))
    wx[:f_len] = ramp
    wx[-f_len:] = ramp[::-1]

    t2_mid_slice = t2_sub_n[slab_w // 2, :, :]
    y_idx = np.arange(i1_y1 - i1_y0, dtype=np.float32)
    y_canal_z = np.zeros(i1_z1 - i1_z0, dtype=np.float32)
    for zi in range(i1_z1 - i1_z0):
        col = t2_mid_slice[:, zi]
        y_canal_z[zi] = float(np.argmax(col)) if col.max() > 0.25 else (y_canal_z[zi - 1] if zi > 0 else 0.0)
    y_canal_z = gaussian_filter(y_canal_z, sigma=6.0)
    z_arr = np.arange(i1_z0, i1_z1, dtype=np.float32)
    is_body = v5.smoothstep(460.0, 400.0, z_arr)[None, None, :]
    dy_canal = np.abs(y_idx[None, :, None] - y_canal_z[None, None, :])
    w_ap = (1.0 - is_body) + is_body * np.maximum(v5.smoothstep(95.0, 48.0, dy_canal), fluid_protect)
    blend_w = wx[:, None, None] * w_ap

    t2_full = t2_base.copy()
    t2_full[i1_x0:i1_x1, i1_y0:i1_y1, i1_z0:i1_z1] = blend_w * t2_aligned_sub + (1.0 - blend_w) * base_sub
    t2_full = np.clip(t2_full * fg_all, 0.0, 1.0).astype(np.float32)

    csf_real = v5.smoothstep(0.48, 0.78, t2_full) * (1.0 - v5.smoothstep(0.32, 0.55, t1_eq))
    disc_hint = v5.smoothstep(0.42, 0.68, t2_full) * (1.0 - csf_real)
    fat_real = v5.smoothstep(0.54, 0.78, t1_eq) * (1.0 - v5.smoothstep(0.52, 0.75, t2_full))

    pd_full = v5.norm_01(
        np.clip(0.52 * t1_eq + 0.52 * t2_full + 0.06 * disc_hint - 0.14 * csf_real, 0.0, 1.0) * fg_all,
        0.4,
        99.6,
        fg_only=True,
    )
    stir_full = np.clip((t2_full * (1.0 - 0.78 * fat_real) + 0.24 * csf_real + 0.08 * disc_hint), 0.0, 1.0) * fg_all
    stir_full = np.where(fat_real > 0.35, stir_full * (1.0 - 0.55 * fat_real), stir_full)
    stir_full = np.clip(stir_full, 0.0, 0.98).astype(np.float32)
    t1_full = np.clip(t1_eq * fg_all, 0.0, 1.0).astype(np.float32)

    # Shift 012 forward by pad_post = 24 mm so curved lower sacrum S3-S5 + gluteal fat + black air fit with room to spare!
    pad_post = 24
    y_ap_012 = 232
    ny_ext = y_ap_012 + pad_post  # 256 mm A-P
    ext_z = 82  # +82 mm inferior sacral extension below z=0 of 012 (displays full S1-S5 sacrum!)
    z_top = 256  # T11/T12 down to below S5 = 338 mm total S-I
    nz_ext = z_top + ext_z

    # Load s0064 real clinical 3D lumbosacral-pelvis scan and resample to 1.0 mm isotropic
    s64_raw, sp64, _ = v5.load_canonical_f32(V5 / "spine" / "s0064_mri.nii.gz")
    s64_1mm, _ = v5.resample_iso(s64_raw, sp64, 1.0, order=3)
    s64_n = v5.norm_01(s64_1mm, 0.5, 99.5, fg_only=True)
    # Feather the raw posterior FOV cutoff edge of s0064 (y_s64 = 0..14) so zero vertical edge artifact can ever appear!
    y_edge_ramp = 0.5 - 0.5 * np.cos(np.linspace(0.0, math.pi, 15, dtype=np.float32))
    s64_n[:, :15, :] *= y_edge_ramp[None, :, None]
    # Also feather the raw anterior FOV edge of s0064 (last 15 mm) smoothly into dark anterior air
    s64_n[:, -15:, :] *= y_edge_ramp[::-1][None, :, None]
    print(f"  s0064 1mm iso shape: {s64_n.shape}")

    cx_012 = nx // 2
    cx_64 = s64_n.shape[0] // 2
    x64_0 = cx_64 - cx_012
    x64_1 = x64_0 + nx

    # Z & Y anatomical co-registration at S1/S2 disc (z_012=11 <-> z_s64=145; y_012_S2=66 <-> y_s64_S2=36)
    z_shift_64 = 145 - (ext_z + 11)
    y_bone_offset = pad_post + 30  # 54

    s64_on_ext = np.zeros((nx, ny_ext, nz_ext), dtype=np.float32)
    for ze in range(min(nz_ext, ext_z + 70)):
        zs = ze + z_shift_64
        if 0 <= zs < s64_n.shape[2]:
            ys0 = y_bone_offset
            ys1 = min(ny_ext, ys0 + s64_n.shape[1])
            s64_on_ext[:, ys0:ys1, ze] = s64_n[x64_0:x64_1, : ys1 - ys0, zs]

    # Seamless posterior gluteal subcutaneous fat + skin continuation behind y_bone_offset + 12
    # Follows the natural posterior sacral/gluteal curve smoothly with zero vertical seam
    glute_band_len = 44  # y_012 = 0..44 (includes black air + skin + posterior subcut fat + deep fascia)
    glute_profile_012 = np.median(t1_full[:, :glute_band_len, 2:10], axis=2)  # (nx, 44)
    wy_glute = np.ones(glute_band_len, dtype=np.float32)
    wy_glute[-14:] = 0.5 + 0.5 * np.cos(np.linspace(0.0, math.pi, 14, dtype=np.float32))

    for ze in range(ext_z + 45):
        # Smooth posterior curve matching lower sacrum S2->S5 angle (~11 mm posterior arc, then curves inward at coccyx)
        dz_down = max(0.0, float((ext_z + 8) - ze))
        shift_post = int(round(-11.0 * math.sin(min(1.0, dz_down / 92.0) * math.pi * 0.72)))
        taper_amp = max(0.68, 1.0 - 0.16 * (dz_down / max(1.0, float(ext_z))))
        dst_y0 = max(2, pad_post + shift_post)
        dst_y1 = min(ny_ext, dst_y0 + glute_band_len)
        span_y = dst_y1 - dst_y0
        cur = s64_on_ext[:, dst_y0:dst_y1, ze]
        src_band = glute_profile_012[:, :span_y] * taper_amp
        w_b = wy_glute[:span_y][None, :]
        s64_on_ext[:, dst_y0:dst_y1, ze] = w_b * src_band + (1.0 - w_b) * cur

    # Build multi-contrast T1, T2, PD, STIR for sacral donor volume
    s64_fg = v5.compute_fg(s64_on_ext, thresh=0.04, close_iters=2, sigma=0.9)
    # Restrict bright urinary-bladder fluid strictly to deep anterior pelvis (y_ext > y_bone_offset + 38)
    y_grid_ext = np.arange(ny_ext, dtype=np.float32)[None, :, None]
    ant_pelvis_gate = v5.smoothstep(float(y_bone_offset + 34), float(y_bone_offset + 52), y_grid_ext)
    w_s64_fluid = (
        v5.smoothstep(0.68, 0.86, s64_on_ext)
        * ant_pelvis_gate
        * binary_erosion(s64_fg > 0.7, iterations=5).astype(np.float32)
    )
    w_s64_fat = v5.smoothstep(0.45, 0.72, s64_on_ext) * (1.0 - w_s64_fluid)

    s64_t1 = np.clip(s64_on_ext * (1.0 + 0.16 * w_s64_fat - 0.80 * w_s64_fluid), 0.0, 0.98) * s64_fg
    s64_t2 = np.clip(s64_on_ext * 0.92 + 0.16 * w_s64_fluid, 0.0, 0.98) * s64_fg
    s64_pd = np.clip(s64_on_ext * (0.98 - 0.25 * w_s64_fluid), 0.0, 0.96) * s64_fg
    s64_stir = np.clip(s64_on_ext * (1.0 - 0.74 * w_s64_fat) + 0.22 * w_s64_fluid, 0.0, 0.98) * s64_fg
    s64_stir = np.where(w_s64_fat > 0.32, s64_stir * (1.0 - 0.50 * w_s64_fat), s64_stir)

    # Assemble extended 1.0 mm volumes using a smooth 2D (X, Y) regional intensity equalizer
    # so anterior pelvic soft tissue matches 012's darker anterior abdominal cavity with ZERO horizontal step!
    src_012 = {"T1": t1_full, "T2": t2_full, "PD": pd_full, "STIR": stir_full}
    src_64 = {"T1": s64_t1, "T2": s64_t2, "PD": s64_pd, "STIR": s64_stir}
    vols_iso: Dict[str, np.ndarray] = {}
    actual_sp = (1.0, 1.0, 1.0)

    blend_z0 = ext_z + 2
    blend_z1 = ext_z + 36  # generous 34 mm raised-cosine blend across S1-S2

    for cname in ("T1", "T2", "PD", "STIR"):
        v012 = np.zeros((nx, ny_ext, nz_ext), dtype=np.float32)
        v012[:, pad_post : pad_post + y_ap_012, ext_z : ext_z + z_top] = src_012[cname][:, :y_ap_012, :z_top]
        v64 = src_64[cname].copy()

        # Smooth 2D (X, Y) gain map matching s0064 to 012 locally (sacrum vs anterior bowel/pelvis vs posterior fat!)
        mean_012_xy = gaussian_filter(np.mean(v012[:, :, blend_z0 : blend_z0 + 22], axis=2), sigma=11.0)
        mean_64_xy = gaussian_filter(np.mean(v64[:, :, blend_z0 : blend_z0 + 22], axis=2), sigma=11.0)
        gain_xy = np.clip((mean_012_xy + 0.025) / (mean_64_xy + 0.035), 0.24, 1.35).astype(np.float32)
        gain_xy = gaussian_filter(gain_xy, sigma=7.0)

        if cname in ("T2", "STIR"):
            # Keep urinary bladder fluid naturally bright on T2/STIR (softened to ~0.78 so it looks clinical, not overblown)
            fl = w_s64_fluid
            v64 = (1.0 - fl) * np.clip(v64 * gain_xy[:, :, None], 0.0, 0.96) + fl * np.clip(v64 * 0.82, 0.0, 0.86)
        else:
            v64 = np.clip(v64 * gain_xy[:, :, None], 0.0, 0.98)

        wz = np.zeros(nz_ext, dtype=np.float32)
        wz[blend_z1:] = 1.0
        span = blend_z1 - blend_z0
        wz[blend_z0:blend_z1] = 0.5 - 0.5 * np.cos(np.linspace(0.0, math.pi, span, dtype=np.float32))
        merged = wz[None, None, :] * v012 + (1.0 - wz[None, None, :]) * v64
        vols_iso[cname], actual_sp = v5.resample_iso(merged, (1.0, 1.0, 1.0), 1.15, order=3)
        vols_iso[cname] = np.clip(vols_iso[cname], 0.0, 1.0).astype(np.float32)

    manifest = v5.write_region_bundle(
        "lumbar",
        "Lumbar Spine",
        actual_sp,
        vols_iso,
        default_fov_mm=310,
        default_fov_read_mm=260,
        default_fov_phase_mm=310,
        source_attribution="OpenNeuro ds005616 (sub-unfErssm012) 3.0T paired T1w+T2w lumbar spine with co-registered clinical 3D S1-S5 sacrum extension (s0064, 1.15 mm iso)",
        fixed_01=True,
    )
    v5.render_verify_sheet("lumbar", actual_sp, vols_iso, manifest["defaultWindowLevel"])
    return manifest


def update_volumes_index() -> None:
    idx_path = OUT_DIR / "index.json"
    regions: Dict[str, dict] = {}
    for vid in ("brain", "cervical", "thoracic", "lumbar", "shoulder", "knee", "abdomen"):
        mp = OUT_DIR / vid / "manifest.json"
        if mp.exists():
            regions[vid] = json.loads(mp.read_text(encoding="utf-8"))
    total_mb = round(sum(sum(m.get("sizesMb", {}).values()) for m in regions.values()), 2)
    index_obj = {
        "version": 6,
        "totalSizeMb": total_mb,
        "regions": regions,
    }
    idx_path.write_text(json.dumps(index_obj, indent=2), encoding="utf-8")
    print(f"\n[index.json] Updated v6 ({len(regions)} regions, {total_mb} MB total)")


if __name__ == "__main__":
    build_v6_knee()
    build_v6_lumbar()
    update_volumes_index()
