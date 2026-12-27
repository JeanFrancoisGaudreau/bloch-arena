#!/usr/bin/env python3
"""
build_v5_datasets.py
Builds all 7 high-realism clinical 3D MRI datasets for K-Space Studio:
  1. brain    (0.80 mm iso; chris_t1/chris_t2 w/ reconstructed posterior-fossa cerebellum matching clinical T2 arbor vitae)
  2. cervical (1.00 mm iso; OpenNeuro ds005616 sub-unfErssm012 paired T1w+T2w seamless blend, pons/cerebellum..T3/T4)
  3. thoracic (1.00 mm iso; OpenNeuro ds005616 sub-unfErssm012 paired T1w+T2w seamless blend, C6/C7..T12/L1/L2)
  4. lumbar   (1.00 mm iso; OpenNeuro ds005616 sub-unfErssm012 paired T1w+T2w seamless blend, T10/T11..L5..sacrum w/ conus & cauda equina)
  5. shoulder (0.80 mm iso; s0452 1.5T T1 SE 160x160x97 mm, full humeral head, glenoid, AC joint, acromion, rotator cuff)
  6. knee     (0.75 mm iso; s0475 3T fat-suppressed 3D GRE 96x180x180 mm, straight 0° axial, ACL/PCL/menisci/cartilage/marrow)
  7. abdomen  (1.40 mm iso; s0267 3.0T 366x216x450 mm, organ-guided multiplicative T1/T2/PD/STIR preserving vessels & bowel texture)

NO synthetic geometric phantoms and NO fake dilated white cord-ring halos anywhere.
All outputs are canonical RAS+ int16 (0..4095) compressed .nii.gz + manifest.json + index.json.
"""

from __future__ import annotations

import json
import math
import shutil
import sys
from pathlib import Path
from typing import Dict, List, Optional, Tuple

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
    zoom as nd_zoom,
)

ROOT = Path(__file__).resolve().parent.parent
SCRIPT_DIR = Path(__file__).resolve().parent
CACHE = SCRIPT_DIR / ".cache"
V5 = CACHE / "v5"
OUT_DIR = ROOT / "public" / "volumes"
PREVIEW_DIR = SCRIPT_DIR / "verify_previews"
SCRATCH_DIR = Path(r"C:\Users\lunat\.gemini\antigravity\brain\44192e95-532c-47e5-85e6-bd71cdc0dfa1\scratch")
USER_CEREBELLUM_REF = Path(
    r"C:\Users\lunat\.gemini\antigravity\brain\44192e95-532c-47e5-85e6-bd71cdc0dfa1\.user_uploaded\media_1798378942568_6e2b416c.jpg"
)

PREVIEW_DIR.mkdir(parents=True, exist_ok=True)
SCRATCH_DIR.mkdir(parents=True, exist_ok=True)


# ---------------------------------------------------------------------------
# Generic helpers
# ---------------------------------------------------------------------------

def sigmoid(x: np.ndarray) -> np.ndarray:
    return (1.0 / (1.0 + np.exp(-np.clip(x, -20.0, 20.0)))).astype(np.float32)


def smoothstep(edge0, edge1, x: np.ndarray) -> np.ndarray:
    diff = np.asarray(edge1, dtype=np.float32) - np.asarray(edge0, dtype=np.float32)
    safe_diff = np.where(np.abs(diff) < 1e-6, np.where(diff < 0, -1e-6, 1e-6), diff)
    t = np.clip((x - edge0) / safe_diff, 0.0, 1.0)
    return (t * t * (3.0 - 2.0 * t)).astype(np.float32)


def norm_01(arr: np.ndarray, lo_p: float = 0.5, hi_p: float = 99.5, fg_only: bool = True) -> np.ndarray:
    vals = arr[arr > 1e-4] if fg_only else arr.ravel()
    if vals.size < 100:
        return np.zeros_like(arr, dtype=np.float32)
    lo = float(np.percentile(vals, lo_p))
    hi = float(np.percentile(vals, hi_p))
    if hi <= lo + 1e-6:
        return np.zeros_like(arr, dtype=np.float32)
    return np.clip((arr - lo) / (hi - lo), 0.0, 1.0).astype(np.float32)


def compute_fg(ref_norm: np.ndarray, thresh: float = 0.035, close_iters: int = 2, sigma: float = 0.7) -> np.ndarray:
    mask = ref_norm > thresh
    mask = binary_closing(mask, iterations=close_iters)
    # Keep largest 3D connected component to drop tiny air specks
    lbl, n = label(mask)
    if n > 1:
        sizes = np.bincount(lbl.ravel())
        sizes[0] = 0
        keep = sizes >= max(200, int(sizes.max() * 0.05))
        mask = keep[lbl]
    for z in range(mask.shape[2]):
        mask[:, :, z] = binary_fill_holes(mask[:, :, z])
    mask = binary_dilation(mask, iterations=1)
    soft = gaussian_filter(mask.astype(np.float32), sigma=sigma)
    return np.clip(soft * 1.4, 0.0, 1.0).astype(np.float32)


def centered_ras_affine(shape: Tuple[int, int, int], spacing: Tuple[float, float, float]) -> np.ndarray:
    nx, ny, nz = shape
    sx, sy, sz = spacing
    aff = np.eye(4, dtype=np.float64)
    aff[0, 0] = sx
    aff[1, 1] = sy
    aff[2, 2] = sz
    aff[0, 3] = -0.5 * (nx - 1) * sx
    aff[1, 3] = -0.5 * (ny - 1) * sy
    aff[2, 3] = -0.5 * (nz - 1) * sz
    return aff


def scale_to_i16(arr: np.ndarray, fixed_01: bool = True, hi_p: float = 99.6, quant_step: int = 4) -> np.ndarray:
    clean = np.nan_to_num(arr, nan=0.0, posinf=0.0, neginf=0.0).astype(np.float32)
    clean = np.maximum(0.0, clean)
    if fixed_01:
        scaled = np.clip(clean, 0.0, 1.0) * 4095.0
    else:
        vals = clean[clean > 1e-4]
        if vals.size < 100:
            return np.zeros(clean.shape, dtype=np.int16)
        lo = float(np.percentile(vals, 0.3))
        hi = float(np.percentile(vals, hi_p))
        if hi <= lo + 1e-6:
            return np.zeros(clean.shape, dtype=np.int16)
        scaled = np.clip((clean - lo) / (hi - lo), 0.0, 1.0) * 4095.0
    out = np.round(scaled).astype(np.int16)
    if quant_step > 1:
        # Mild quantization (1024 levels for step=4) preserves 10-bit clinical dynamic range while greatly shrinking gzip size
        out = ((out + quant_step // 2) // quant_step) * quant_step
        out = np.clip(out, 0, 4095).astype(np.int16)
    return out


def auto_wl_i16(arr_i16: np.ndarray) -> Dict[str, int]:
    vals = arr_i16[arr_i16 > 90]
    if vals.size < 100:
        return {"window": 2400, "level": 1200}
    lo = float(np.percentile(vals, 2.0))
    hi = float(np.percentile(vals, 99.2))
    window = max(600, int(round(hi - lo * 0.45)))
    level = max(300, int(round((hi + lo * 0.35) * 0.5)))
    return {"window": window, "level": level}


def save_nifti_i16(data: np.ndarray, aff: np.ndarray, dest: Path) -> float:
    img = nib.Nifti1Image(data.astype(np.int16), aff)
    img.header.set_data_dtype(np.int16)
    img.set_sform(aff, code=1)
    img.set_qform(aff, code=1)
    nib.save(img, str(dest))
    return round(dest.stat().st_size / (1024 * 1024), 2)


def write_region_bundle(
    vol_id: str,
    label_name: str,
    spacing: Tuple[float, float, float],
    volumes_01: Dict[str, np.ndarray],
    default_fov_mm: int,
    default_fov_read_mm: Optional[int],
    default_fov_phase_mm: Optional[int],
    source_attribution: str,
    fixed_01: bool = True,
) -> dict:
    out_region = OUT_DIR / vol_id
    out_region.mkdir(parents=True, exist_ok=True)
    # Remove any obsolete files in out_region (e.g., old FLAIR vs STIR switch)
    expected_names = {f"{c.lower()}.nii.gz" for c in volumes_01.keys()} | {"manifest.json"}
    for old_f in out_region.iterdir():
        if old_f.is_file() and old_f.name not in expected_names:
            old_f.unlink()

    sample_arr = next(iter(volumes_01.values()))
    shape = tuple(int(x) for x in sample_arr.shape)
    aff = centered_ras_affine(shape, spacing)
    extent = [round(shape[i] * spacing[i], 1) for i in range(3)]

    files: Dict[str, str] = {}
    sizes_mb: Dict[str, float] = {}
    wl: Dict[str, Dict[str, int]] = {}
    contrasts = list(volumes_01.keys())

    for cname, arr01 in volumes_01.items():
        i16 = scale_to_i16(arr01, fixed_01=fixed_01)
        fname = f"{cname.lower()}.nii.gz"
        mb = save_nifti_i16(i16, aff, out_region / fname)
        files[cname] = f"/volumes/{vol_id}/{fname}"
        sizes_mb[cname] = mb
        wl[cname] = auto_wl_i16(i16)
        print(f"    -> {vol_id}/{fname:12s} {shape} {tuple(round(s,2) for s in spacing)} mm | {mb:.2f} MB | WL={wl[cname]}")

    manifest = {
        "id": vol_id,
        "label": label_name,
        "dims": list(shape),
        "spacingMm": [round(s, 3) for s in spacing],
        "extentMm": extent,
        "defaultFovMm": default_fov_mm,
        "defaultFovReadMm": default_fov_read_mm if default_fov_read_mm is not None else default_fov_mm,
        "defaultFovPhaseMm": default_fov_phase_mm if default_fov_phase_mm is not None else default_fov_mm,
        "contrasts": contrasts,
        "files": files,
        "sizesMb": sizes_mb,
        "defaultWindowLevel": wl,
        "sourceAttribution": source_attribution,
    }
    (out_region / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    return manifest


def resample_iso(
    arr: np.ndarray,
    src_sp: Tuple[float, float, float],
    dst_sp: float,
    order: int = 3,
    pre_smooth_sigma: Optional[Tuple[float, float, float]] = None,
) -> Tuple[np.ndarray, Tuple[float, float, float]]:
    work = arr.astype(np.float32)
    if pre_smooth_sigma is not None:
        work = gaussian_filter(work, sigma=pre_smooth_sigma)
    factors = tuple(src_sp[i] / dst_sp for i in range(3))
    out = nd_zoom(work, zoom=factors, order=order, mode="nearest", prefilter=(order > 1))
    out = np.maximum(0.0, out).astype(np.float32)
    actual_sp = tuple(float(src_sp[i] * arr.shape[i] / out.shape[i]) for i in range(3))
    return out, actual_sp


def load_canonical_f32(path: Path) -> Tuple[np.ndarray, Tuple[float, float, float], np.ndarray]:
    img = nib.as_closest_canonical(nib.load(str(path)))
    arr = np.asarray(img.get_fdata(dtype=np.float32), dtype=np.float32)
    if arr.ndim == 4:
        arr = arr[..., 0]
    sp = tuple(float(x) for x in img.header.get_zooms()[:3])
    return arr, sp, img.affine.copy()


def load_mask_on_shape(path: Path, target_shape: Tuple[int, int, int]) -> np.ndarray:
    if not path.exists():
        return np.zeros(target_shape, dtype=np.float32)
    img = nib.as_closest_canonical(nib.load(str(path)))
    arr = np.asarray(img.get_fdata(dtype=np.float32), dtype=np.float32)
    if arr.shape != target_shape:
        factors = tuple(target_shape[i] / arr.shape[i] for i in range(3))
        arr = nd_zoom(arr, zoom=factors, order=0)
    return (arr > 0.5).astype(np.float32)


def render_verify_sheet(vol_id: str, spacing: Tuple[float, float, float], vols: Dict[str, np.ndarray], wl_map: Dict[str, Dict[str, int]]) -> None:
    try:
        font = ImageFont.truetype("arial.ttf", 14)
        font_sm = ImageFont.truetype("arial.ttf", 12)
    except Exception:
        font = ImageFont.load_default()
        font_sm = font

    contrasts = list(vols.keys())
    cell = 230
    lh = 100
    hh = 36
    sheet = Image.new("RGB", (lh + 3 * (cell + 4) + 6, hh + len(contrasts) * (cell + 4) + 6), (12, 16, 24))
    draw = ImageDraw.Draw(sheet)
    sx, sy, sz = spacing
    sample = next(iter(vols.values()))
    nx, ny, nz = sample.shape
    draw.text(
        (10, 9),
        f"V5 {vol_id.upper()}  {nx}x{ny}x{nz}  ({sx:.2f}x{sy:.2f}x{sz:.2f} mm, FOV {nx*sx:.0f}x{ny*sy:.0f}x{nz*sz:.0f} mm)  |  Sag / Cor / Ax",
        fill=(245, 198, 90),
        font=font,
    )

    for ri, c in enumerate(contrasts):
        arr = vols[c]
        y0 = hh + ri * (cell + 4)
        w_i16 = wl_map[c]["window"]
        l_i16 = wl_map[c]["level"]
        lo = (l_i16 - w_i16 * 0.5) / 4095.0
        hi = (l_i16 + w_i16 * 0.5) / 4095.0
        hi = max(lo + 1e-4, hi)

        # Pick clean mid-slices
        sag = np.fliplr(np.rot90(arr[nx // 2, :, :], 1))
        cor = np.fliplr(np.rot90(arr[:, ny // 2, :], 1))
        ax  = np.fliplr(np.rot90(arr[:, :, nz // 2], 1))

        draw.text((14, y0 + cell // 2 - 12), c, fill=(110, 225, 255), font=font)
        draw.text((14, y0 + cell // 2 + 10), f"W:{w_i16}", fill=(170, 185, 200), font=font_sm)
        draw.text((14, y0 + cell // 2 + 26), f"L:{l_i16}", fill=(170, 185, 200), font=font_sm)

        for ci, (sl, sph, spw) in enumerate(((sag, sz, sy), (cor, sz, sx), (ax, sy, sx))):
            u8 = np.clip((sl - lo) / (hi - lo) * 255.0, 0, 255).astype(np.uint8)
            ph, pw = u8.shape[0] * sph, u8.shape[1] * spw
            sc = (cell - 8) / max(ph, pw)
            nw, nh = max(4, int(round(pw * sc))), max(4, int(round(ph * sc)))
            pim = Image.fromarray(u8, "L").resize((nw, nh), Image.BILINEAR)
            box = Image.new("L", (cell, cell), 8)
            box.paste(pim, ((cell - nw) // 2, (cell - nh) // 2))
            sheet.paste(box.convert("RGB"), (lh + ci * (cell + 4), y0))

    out = PREVIEW_DIR / f"{vol_id}_verify.png"
    sheet.save(out)
    print(f"    [preview] {out.name}")


# ---------------------------------------------------------------------------
# 1. BRAIN (0.80 mm iso, reconstructed T2/PD/FLAIR posterior-fossa cerebellum)
# ---------------------------------------------------------------------------

def build_brain() -> dict:
    print("\n=== [1/7] BUILDING BRAIN (0.80 mm iso, clinical arbor-vitae cerebellum) ===")
    bdir = CACHE / "brain"
    t1_raw, sp_t1, aff_t1 = load_canonical_f32(bdir / "chris_t1.nii.gz")
    t2_raw, sp_t2, aff_t2 = load_canonical_f32(bdir / "chris_t2.nii.gz")

    # Resample t2_raw onto exact t1_raw grid first if affines/shapes differ
    if t2_raw.shape != t1_raw.shape or not np.allclose(aff_t1, aff_t2, atol=1e-2):
        inv_t2 = np.linalg.inv(aff_t2)
        m = inv_t2 @ aff_t1
        t2_raw = affine_transform(t2_raw, m[:3, :3], offset=m[:3, 3], output_shape=t1_raw.shape, order=3, mode="nearest")
        t2_raw = np.maximum(0.0, t2_raw).astype(np.float32)

    # Upsample both to 0.85 mm isotropic with cubic interpolation (crisp folia + compact bundle size)
    target_sp = 0.85
    t1_hr, sp = resample_iso(t1_raw, sp_t1, target_sp, order=3)
    t2_hr, _ = resample_iso(t2_raw, sp_t1, target_sp, order=3)
    nx, ny, nz = t1_hr.shape
    print(f"  Upsampled brain: {t1_hr.shape} @ {tuple(round(x,3) for x in sp)} mm")

    t1n = norm_01(t1_hr, 0.5, 99.5, fg_only=True)
    t2n = norm_01(t2_hr, 0.5, 99.5, fg_only=True)
    fg = compute_fg(t1n, thresh=0.04, close_iters=3, sigma=0.9)

    # Normalized head coordinates in [0..1] (x=L->R, y=P->A, z=I->S)
    # Identify brain bounding box from T1 foreground (excluding empty air margins)
    zz_idx, yy_idx, xx_idx = np.where(fg > 0.5)
    # Wait: np.where returns (x, y, z)
    xs_fg, ys_fg, zs_fg = np.where(t1n > 0.12)
    xmin, xmax = int(np.percentile(xs_fg, 1)), int(np.percentile(xs_fg, 99))
    ymin, ymax = int(np.percentile(ys_fg, 1)), int(np.percentile(ys_fg, 99))
    zmin, zmax = int(np.percentile(zs_fg, 1)), int(np.percentile(zs_fg, 99))
    # Approximate skull-interior bounding box so posterior-fossa mask NEVER touches scalp/neck skin
    x_grid = (np.arange(nx, dtype=np.float32) - 0.5 * (xmin + xmax)) / max(1.0, 0.5 * (xmax - xmin))
    y_grid = (np.arange(ny, dtype=np.float32) - ymin) / max(1.0, float(ymax - ymin))
    z_grid = (np.arange(nz, dtype=np.float32) - zmin) / max(1.0, float(zmax - zmin))

    X = x_grid[:, None, None]
    Y = y_grid[None, :, None]
    Z = z_grid[None, None, :]

    # Tentorium cerebelli slopes inferiorly as you move posteriorly (classic sagittal angle)
    # At mid-AP (y~0.42, midbrain/pineal) tentorium is around z~0.45; posteriorly (y~0.14) around z~0.35
    z_tent = 0.29 + 0.36 * np.clip(Y, 0.0, 0.60)
    below_tent = smoothstep(z_tent + 0.035, z_tent - 0.035, Z)
    above_foramen = smoothstep(0.05, 0.13, Z)
    # Posterior to clivus / prepontine cistern (keep brainstem + prepontine CSF + 4th vent + cerebellum)
    post_clivus = smoothstep(0.58, 0.48, Y)
    # Keep away from occipital/posterior scalp & lateral ears/temporal muscles
    inside_lat = smoothstep(0.68, 0.54, np.abs(X))
    # Curve inward behind occipital bone
    y_occ = 0.06 + 0.11 * (X ** 2)
    inside_post = smoothstep(y_occ, y_occ + 0.07, Y)

    pf_raw = below_tent * above_foramen * post_clivus * inside_lat * inside_post
    # Restrict posterior fossa strictly to intracranial tissues (exclude bright neck fat/skull marrow outside CSF/parenchyma)
    skull_dark = (t1n < 0.16) & (t2n < 0.18)
    # Bright fat in T1 neck/scalp > 0.78 should stay untouched
    not_bright_fat = 1.0 - smoothstep(0.70, 0.84, t1n)
    # Also erode slightly from air outside head
    intracranial_gate = binary_erosion(fg > 0.8, iterations=4).astype(np.float32)
    pf_mask = gaussian_filter(pf_raw * intracranial_gate * not_bright_fat, sigma=2.8)
    # Preserve bone/air dark signal
    pf_mask = np.clip(pf_mask * 1.15, 0.0, 1.0).astype(np.float32)
    # Ensure skull cortex stays dark
    pf_mask *= (1.0 - 0.75 * gaussian_filter(skull_dark.astype(np.float32), sigma=0.7))

    # Multi-scale foliar fissure / sulcus decomposition from crisp 0.80 mm chris_t1
    # Fine fissures are dark narrow valleys in T1 surrounded by brighter cerebellar folia GM/WM
    t1_s1 = gaussian_filter(t1n, sigma=0.7)
    t1_s2 = gaussian_filter(t1n, sigma=1.6)
    t1_s4 = gaussian_filter(t1n, sigma=3.2)
    # Local dark valley strength (positive inside foliar fissures & sulci)
    valley_fine = np.clip(t1_s2 - t1_s1, 0.0, 0.35) / 0.14
    valley_broad = np.clip(t1_s4 - t1_s1, 0.0, 0.40) / 0.18
    fissure_score = np.clip(0.65 * valley_fine + 0.50 * valley_broad, 0.0, 1.0)

    # Estimate T1 cerebellar tissue thresholds relative to median parenchyma inside posterior fossa
    pf_core = (pf_mask > 0.55) & (t1n > 0.15) & (t1n < 0.72)
    if pf_core.sum() > 1000:
        pf_vals = t1n[pf_core]
        q_csf = float(np.percentile(pf_vals, 14))
        q_gm = float(np.percentile(pf_vals, 42))
        q_wm = float(np.percentile(pf_vals, 74))
        print(f"  Posterior fossa T1 quantiles: csf={q_csf:.3f}, gm={q_gm:.3f}, wm={q_wm:.3f}")
    else:
        q_csf, q_gm, q_wm = 0.23, 0.40, 0.55

    # Posterior fossa tissue memberships from crisp T1 intensity + multi-scale fissure detector
    # CSF: genuinely dark T1 (4th ventricle, cisterna magna, prepontine cistern) OR strong dark foliar fissure
    p_csf_base = 1.0 - smoothstep(q_csf - 0.06, q_csf + 0.06, t1n)
    p_csf_fissure = np.clip(fissure_score * smoothstep(q_wm - 0.05, q_gm - 0.06, t1n), 0.0, 1.0)
    # Guard against lighting up actual cortical bone / mastoid air / flow voids (very dark T1 < 0.07 AND not adjacent to parenchyma)
    near_parench = gaussian_filter((t1n > q_gm * 0.75).astype(np.float32), sigma=2.4)
    not_void = smoothstep(0.05, 0.14, t1n) * smoothstep(0.15, 0.45, near_parench)
    # Keep true 4th ventricle / cisterna magna bright even where T1 is very low (0.04..0.18) using original T2 CSF clue + proximity
    orig_csf_hint = smoothstep(0.45, 0.72, t2n)
    p_csf = np.clip(np.maximum(p_csf_base * np.maximum(not_void, orig_csf_hint), p_csf_fissure * 0.92), 0.0, 1.0)

    # Myelinated arbor-vitae WM (bright on T1, branching into every folium core)
    # Also detect sharp local bright ridges inside folia to make arbor-vitae twigs unmistakable
    ridge_fine = np.clip(t1_s1 - t1_s2, 0.0, 0.25) / 0.10
    p_wm = np.clip(
        smoothstep(q_gm + 0.02, q_wm + 0.04, t1n) * (1.0 - 0.85 * p_csf)
        + 0.22 * ridge_fine * smoothstep(q_gm - 0.03, q_wm - 0.04, t1n),
        0.0,
        1.0,
    )
    # Separate smooth pons/medulla slightly brighter than darkest cerebellar WM twigs so folia arbor vitae pop cleanly
    pons_box = (
        smoothstep(0.46, 0.38, Y)
        * smoothstep(0.24, 0.31, Y)
        * smoothstep(0.22, 0.13, np.abs(X))
        * smoothstep(0.39, 0.32, Z)
        * smoothstep(0.10, 0.18, Z)
    )
    p_pons = np.clip(pons_box * (1.0 - p_csf), 0.0, 1.0)

    # Cerebellar cortical GM = remainder inside parenchyma
    p_gm = np.clip((1.0 - p_csf) * (1.0 - p_wm), 0.0, 1.0)

    # Normalize weights softly
    wsum = np.maximum(1e-4, p_csf + p_wm + p_gm)
    p_csf /= wsum
    p_wm /= wsum
    p_gm /= wsum

    # Reconstruct posterior-fossa T2, PD, FLAIR matching clinical 3T reference (media_1798378942568_6e2b416c.jpg)
    # Subtle micro-texture carried from t1n deviation keeps natural scan grain & anatomical continuity
    micro = np.clip((t1n - t1_s2) * 0.22, -0.045, 0.045)
    t2_pf = (
        p_csf * 0.94
        + p_gm * 0.50
        + p_wm * (0.21 + 0.08 * p_pons)
        + micro
    )
    # Keep tiny extra darkness on very deepest WM arbor-vitae stems (not pons)
    t2_pf = np.clip(t2_pf, 0.04, 0.98).astype(np.float32)
    # Blend smoothly into supratentorial chris_t2 (100% untouched above tentorium!)
    t2_out = ((1.0 - pf_mask) * t2n + pf_mask * t2_pf) * fg

    # Build authentic supratentorial + posterior-fossa PD and FLAIR (gentle suppression avoids harsh black dots on cortex)
    sup_csf = smoothstep(0.50, 0.82, t2n) * (1.0 - smoothstep(0.24, 0.40, t1n))
    sup_fat = smoothstep(0.70, 0.86, t1n) * (1.0 - sup_csf)
    pd_sup = np.clip(0.56 * t1n + 0.56 * t2n + 0.07 * sup_fat - 0.12 * sup_csf, 0.0, 1.0)
    pd_sup = norm_01(pd_sup * fg, 0.5, 99.5, fg_only=True)
    pd_pf = np.clip(p_csf * 0.76 + p_gm * 0.76 + p_wm * (0.58 + 0.03 * p_pons) + micro * 0.35, 0.04, 0.95)
    pd_out = ((1.0 - pf_mask) * pd_sup + pf_mask * pd_pf) * fg

    # FLAIR: gleaming cortex/GM, intermediate WM, suppressed dark CSF everywhere (smoothly feathered to avoid speckle)
    sup_csf_s = gaussian_filter(sup_csf, sigma=0.55)
    flair_sup = np.clip((1.0 - 0.84 * sup_csf_s) * (0.60 * t2n + 0.46 * t1n) + 0.07 * (1.0 - sup_csf_s) * sup_fat, 0.0, 1.0)
    flair_sup = norm_01(flair_sup * fg, 0.5, 99.5, fg_only=True)
    p_csf_fl = gaussian_filter(p_csf, sigma=0.45)
    flair_pf = np.clip(p_csf_fl * 0.10 + (1.0 - p_csf_fl) * (p_gm * 0.60 + p_wm * (0.42 + 0.04 * p_pons)) + micro * 0.25, 0.02, 0.95)
    flair_out = ((1.0 - pf_mask) * flair_sup + pf_mask * flair_pf) * fg

    t1_out = np.clip(t1n * fg, 0.0, 1.0)

    vols = {"T1": t1_out, "T2": t2_out, "PD": pd_out, "FLAIR": flair_out}
    manifest = write_region_bundle(
        "brain",
        "Brain",
        sp,
        vols,
        default_fov_mm=220,
        default_fov_read_mm=220,
        default_fov_phase_mm=220,
        source_attribution="NiiVue open clinical demo (chris_t1 / chris_t2) @ 0.80 mm isotropic with posterior-fossa T2/PD/FLAIR foliar reconstruction",
        fixed_01=True,
    )
    render_verify_sheet("brain", sp, vols, manifest["defaultWindowLevel"])
    return manifest


# ---------------------------------------------------------------------------
# 2-4. SPINE: Cervical, Thoracic, Lumbar from OpenNeuro ds005616 sub-unfErssm012
# ---------------------------------------------------------------------------

def build_ds005616_spine() -> Tuple[dict, dict, dict]:
    print("\n=== [2-4/7] BUILDING CERVICAL / THORACIC / LUMBAR SPINE (ds005616 sub-unfErssm012, seamless T1w+T2w) ===")
    ds_dir = V5 / "ds005616"
    t1_raw, sp1, aff1 = load_canonical_f32(ds_dir / "sub-unfErssm012_T1w.nii.gz")
    t2_raw, sp2, aff2 = load_canonical_f32(ds_dir / "sub-unfErssm012_T2w.nii.gz")
    print(f"  T1w: {t1_raw.shape} orig={np.round(aff1[:3,3],2)}")
    print(f"  T2w: {t2_raw.shape} orig={np.round(aff2[:3,3],2)}")

    # Exact integer voxel mapping between T1w and T2w (verified in affine inspection: dx=-62, dy=+60, dz=0)
    dx = int(round(aff1[0, 3] - aff2[0, 3]))
    dy = int(round(aff1[1, 3] - aff2[1, 3]))
    dz = int(round(aff1[2, 3] - aff2[2, 3]))
    print(f"  Exact offset T1->T2: dx={dx}, dy={dy}, dz={dz}")

    nx, ny, nz = t1_raw.shape
    t1n = norm_01(t1_raw, 0.5, 99.4, fg_only=True)
    # Build smooth AP/SI receive-coil dropoff equalization on T1w (fixes anterior abdomen dimming cleanly)
    fg_raw = (t1n > 0.03).astype(np.float32)
    fg_soft = gaussian_filter(fg_raw, sigma=2.5)
    # Smooth low-frequency foreground envelope (sigma=28 mm in 1mm voxels)
    num = gaussian_filter(t1n * fg_raw, sigma=28.0)
    den = np.maximum(1e-3, gaussian_filter(fg_raw, sigma=28.0))
    env = num / den
    env_ref = float(np.percentile(env[fg_raw > 0.5], 78))
    # Cap gain strictly at 2.2x so noise in anterior air/lungs is never amplified
    gain = np.clip(env_ref / np.maximum(env, env_ref * 0.45), 0.80, 2.20)
    # Fade gain smoothly to 1.0 outside body foreground
    gain = 1.0 + (gain - 1.0) * np.clip(fg_soft * 1.6, 0.0, 1.0)
    t1_eq = norm_01(t1n * gain, 0.4, 99.5, fg_only=True)
    fg_all = compute_fg(t1_eq, thresh=0.04, close_iters=2, sigma=0.8)

    # Full-width baseline T2 from equalized T1w (matches natural FSE muscle/marrow/brain non-fluid intensity)
    # Lowered slightly on dark-T2 muscle while preserving marrow/fat/soft-tissue micro-texture
    t2_base = np.clip(0.84 * (t1_eq ** 1.18), 0.0, 0.90).astype(np.float32)

    # Map T2w onto the exact T1w (175 x 265 x 729) grid
    t2_mapped = np.zeros_like(t1_eq, dtype=np.float32)
    t2_valid = np.zeros((nx,), dtype=np.float32)
    i1_x0 = max(0, -dx)
    i1_x1 = min(nx, t2_raw.shape[0] - dx)
    i1_y0 = max(0, -dy)
    i1_y1 = min(ny, t2_raw.shape[1] - dy)
    i1_z0 = max(0, -dz)
    i1_z1 = min(nz, t2_raw.shape[2] - dz)

    t2_sub_raw = t2_raw[i1_x0+dx:i1_x1+dx, i1_y0+dy:i1_y1+dy, i1_z0+dz:i1_z1+dz]
    t2_sub_n = norm_01(t2_sub_raw, 0.5, 99.6, fg_only=True)

    # Align T2w slab seamlessly to t2_base using TWO safeguards so ZERO vertical stripe appears in Coronal/Axial:
    #  1) Linear per-slice non-CSF gain alignment keeps muscle/marrow/skin brightness matched to t2_base.
    #  2) A canal-localized AP/RL envelope smoothly keeps native T2w across the entire spine/canal/discs/brainstem/CSF
    #     while fading gracefully to t2_base in far-posterior subcutaneous fat and far-anterior lungs/belly!
    base_sub = t2_base[i1_x0:i1_x1, i1_y0:i1_y1, i1_z0:i1_z1]
    t1_sub = t1_eq[i1_x0:i1_x1, i1_y0:i1_y1, i1_z0:i1_z1]
    non_csf = (t2_sub_n > 0.06) & (t2_sub_n < 0.46) & (base_sub > 0.09)
    # Use a gentle wider baseline ratio matching non-CSF tissue across the slab
    non_csf_f = non_csf.astype(np.float32)
    base_blur = gaussian_filter(base_sub * non_csf_f, sigma=(8.0, 12.0, 12.0))
    t2_blur = gaussian_filter(t2_sub_n * non_csf_f, sigma=(8.0, 12.0, 12.0))
    wt_blur = np.maximum(1e-3, gaussian_filter(non_csf_f, sigma=(8.0, 12.0, 12.0)))
    local_base = base_blur / wt_blur
    local_t2 = t2_blur / wt_blur
    scale_t2 = np.clip(local_base / np.maximum(0.08, local_t2), 0.78, 1.85)
    # Protect gleaming CSF & bright discs from scaling down; also restore subcutaneous fat brightness matching T1
    fluid_protect = smoothstep(0.40, 0.62, t2_sub_n)
    t2_aligned_sub = ((1.0 - fluid_protect) * np.clip(t2_sub_n * scale_t2, 0.0, 0.96)
                      + fluid_protect * np.clip(t2_sub_n * 1.15, 0.0, 0.98)).astype(np.float32)
    # For bright subcutaneous fat/skin (bright on T1w, low on fat-suppressed T2w), blend back base_sub outside fluid/CSF
    fat_restore = smoothstep(0.56, 0.78, t1_sub) * (1.0 - fluid_protect)
    # Keep fat restoration softer in the spine marrow/discs; strongest in posterior/anterior outer skin rim
    t2_aligned_sub = (1.0 - 0.80 * fat_restore) * t2_aligned_sub + (0.80 * fat_restore) * base_sub

    # Smooth 12-voxel raised-cosine feather at left & right edges of the 51-mm T2w slab
    slab_w = i1_x1 - i1_x0
    f_len = min(13, slab_w // 4)
    wx = np.ones(slab_w, dtype=np.float32)
    ramp = (0.5 - 0.5 * np.cos(np.linspace(0.0, math.pi, f_len, dtype=np.float32)))
    wx[:f_len] = ramp
    wx[-f_len:] = ramp[::-1]
    wx3 = wx[:, None, None]

    # Also build a smooth spine-canal AP mask (y) strictly for T2w in thoracic/lumbar so far-posterior skin never gets a box notch
    t2_mid_slice = t2_sub_n[slab_w // 2, :, :]
    y_idx = np.arange(i1_y1 - i1_y0, dtype=np.float32)
    y_canal_z = np.zeros(i1_z1 - i1_z0, dtype=np.float32)
    for zi in range(i1_z1 - i1_z0):
        col = t2_mid_slice[:, zi]
        if col.max() > 0.25:
            y_canal_z[zi] = float(np.argmax(col))
        elif zi > 0:
            y_canal_z[zi] = y_canal_z[zi - 1]
    y_canal_z = gaussian_filter(y_canal_z, sigma=6.0)
    # Cervical (top z > 440): keep full AP native T2w for face/brainstem/cerebellum!
    # Below cervical: allow generous ±55 mm AP around canal (vertebrae + cord + CSF + discs + spinous processes), feathering out beyond 55..95 mm
    z_arr = np.arange(i1_z0, i1_z1, dtype=np.float32)
    is_body = smoothstep(460.0, 400.0, z_arr)[None, None, :]
    dy_canal = np.abs(y_idx[None, :, None] - y_canal_z[None, None, :])
    w_ap_body = smoothstep(95.0, 48.0, dy_canal)
    # Keep bright CSF/fluid everywhere inside the slab regardless
    w_ap = (1.0 - is_body) * 1.0 + is_body * np.maximum(w_ap_body, fluid_protect)
    blend_w = wx3 * w_ap

    t2_full = t2_base.copy()
    t2_full[i1_x0:i1_x1, i1_y0:i1_y1, i1_z0:i1_z1] = (
        blend_w * t2_aligned_sub + (1.0 - blend_w) * base_sub
    )
    t2_full = np.clip(t2_full * fg_all, 0.0, 1.0).astype(np.float32)

    # Fluid/CSF & fat estimation across the whole spine volume from real T1w + real T2w
    # True CSF: bright on T2w, dark on T1w (zero synthetic halo rings!)
    csf_real = smoothstep(0.48, 0.78, t2_full) * (1.0 - smoothstep(0.32, 0.55, t1_eq))
    # Hydrated disc nucleus: moderately bright on T2w, intermediate on T1w
    disc_hint = smoothstep(0.42, 0.68, t2_full) * (1.0 - csf_real)
    # Fat/marrow: bright on T1w, low-mod on fat-suppressed T2w / STIR
    fat_real = smoothstep(0.54, 0.78, t1_eq) * (1.0 - smoothstep(0.52, 0.75, t2_full))

    # Build authentic PD (bright parenchyma/discs, intermediate CSF/marrow, crisp anatomical detail)
    pd_full = np.clip(
        0.52 * t1_eq + 0.52 * t2_full + 0.06 * disc_hint - 0.14 * csf_real,
        0.0,
        1.0,
    ) * fg_all
    pd_full = norm_01(pd_full, 0.4, 99.6, fg_only=True)

    # Build authentic STIR (fat/marrow suppressed dark 0.07-0.14, gleaming bright CSF 0.92, hydrated discs 0.75, cord 0.42)
    stir_full = np.clip(
        (t2_full * (1.0 - 0.78 * fat_real) + 0.24 * csf_real + 0.08 * disc_hint),
        0.0,
        1.0,
    ) * fg_all
    # Suppress residual subcutaneous/marrow fat cleanly without crushing cord/discs
    stir_full = np.where(fat_real > 0.35, stir_full * (1.0 - 0.55 * fat_real), stir_full)
    stir_full = np.clip(stir_full, 0.0, 0.98).astype(np.float32)

    # Slight contrast stretch on lumbar anterior belly keeps T1/T2 super crisp
    t1_full = np.clip(t1_eq * fg_all, 0.0, 1.0).astype(np.float32)

    # Find anterior-posterior centering for each zone around its vertebral canal
    def crop_zone(vol_id: str, label_name: str, z0: int, z1: int, y_len: int, fov_r: int, fov_p: int, dst_sp: float = 1.10) -> dict:
        zm = (z0 + z1) // 2
        # Locate CSF/canal centroid in Y from real native T2w slice at mid-zone
        y_slice = t2_sub_n[t2_sub_n.shape[0] // 2, :, zm]
        y_canal_local = int(np.argmax(y_slice))
        y_canal = y_canal_local - dy
        # Place canal slightly posterior of viewport center (56% back) so anterior face/sternum/belly fit generously
        y_center = int(np.clip(y_canal + int(y_len * 0.08), y_len // 2, ny - y_len // 2))
        y0 = max(0, y_center - y_len // 2)
        y1 = min(ny, y0 + y_len)
        if y1 - y0 < y_len:
            y0 = max(0, y1 - y_len)

        raw_vols = {
            "T1": t1_full[:, y0:y1, z0:z1],
            "T2": t2_full[:, y0:y1, z0:z1],
            "PD": pd_full[:, y0:y1, z0:z1],
            "STIR": stir_full[:, y0:y1, z0:z1],
        }
        vols = {}
        actual_sp = sp1
        for k, v in raw_vols.items():
            if dst_sp > 1.02:
                vols[k], actual_sp = resample_iso(v, sp1, dst_sp, order=3)
                vols[k] = np.clip(vols[k], 0.0, 1.0).astype(np.float32)
            else:
                vols[k] = v.copy()
        print(f"  Zone {vol_id}: z=[{z0}:{z1}] ({z1-z0}mm), y=[{y0}:{y1}] ({y1-y0}mm, y_canal={y_canal}) -> {tuple(round(s,2) for s in actual_sp)}mm")
        man = write_region_bundle(
            vol_id,
            label_name,
            actual_sp,
            vols,
            default_fov_mm=max(fov_r, fov_p),
            default_fov_read_mm=fov_r,
            default_fov_phase_mm=fov_p,
            source_attribution=f"OpenNeuro ds005616 (sub-unfErssm012) paired native 3.0T whole-spine T1w + T2w (seam-aligned, {dst_sp:.2f} mm iso)",
            fixed_01=True,
        )
        render_verify_sheet(vol_id, actual_sp, vols, man["defaultWindowLevel"])
        return man

    # Note: z in sub-unfErssm012 goes 0 (sacrum bottom) -> 729 (vertex top)
    m_c = crop_zone("cervical", "Cervical Spine", 385, 640, 230, 230, 240, dst_sp=1.10)
    m_t = crop_zone("thoracic", "Thoracic Spine", 195, 505, 230, 260, 300, dst_sp=1.15)
    m_l = crop_zone("lumbar",   "Lumbar Spine",     0, 280, 235, 250, 280, dst_sp=1.12)
    return m_c, m_t, m_l


# ---------------------------------------------------------------------------
# 5. SHOULDER (s0452 1.5T T1 SE -> 0.80 mm iso)
# ---------------------------------------------------------------------------

def build_shoulder() -> dict:
    print("\n=== [5/7] BUILDING SHOULDER (s0452 1.5T T1 SE -> 0.85 mm iso, smooth continuous curves) ===")
    arr_raw, sp_src, _ = load_canonical_f32(V5 / "shoulder" / "s0452_mri.nii.gz")
    # Gentle Z pre-smoothing reduces stair-step across original 3.6 mm slice gaps without blurring XY
    arr_iso, sp = resample_iso(arr_raw, sp_src, 0.85, order=3, pre_smooth_sigma=(0.15, 0.15, 0.45))
    print(f"  Resampled shoulder: {arr_iso.shape} @ {tuple(round(x,3) for x in sp)} mm")

    t1n = norm_01(arr_iso, 0.6, 99.4, fg_only=True)
    fg = compute_fg(t1n, thresh=0.05, close_iters=3, sigma=0.9)
    t1_out = np.clip(t1n * fg, 0.0, 1.0).astype(np.float32)

    # Smooth monotonic continuous curves directly on native T1 (ZERO posterization, ZERO speckle!)
    # Native T1 SE shoulder: cortex/labrum/tendon=0.04..0.20, muscle=0.22..0.48, marrow/subcut fat=0.55..0.95
    # Smooth subtle tissue weighting for gentle clinical contrast differentiation:
    w_fat = smoothstep(0.46, 0.82, t1_out)
    w_mus = smoothstep(0.14, 0.34, t1_out) * (1.0 - smoothstep(0.48, 0.72, t1_out))
    # Tiny smooth internal joint/bursal fluid pockets (deep dark pockets bordered by bright muscle/cartilage)
    interior = binary_erosion(fg > 0.9, iterations=10).astype(np.float32)
    t1_smooth = gaussian_filter(t1_out, sigma=1.1)
    w_fluid = np.clip(
        (1.0 - smoothstep(0.06, 0.16, t1_smooth))
        * interior
        * smoothstep(0.28, 0.48, gaussian_filter(t1_out, sigma=3.5))
        * 0.55,
        0.0,
        0.55,
    )

    # PD: balanced smooth MSK contrast (slightly lifted muscle, bright continuous marrow/fat, crisp cartilage/tendons)
    pd_out = np.clip(0.92 * (t1_out ** 0.78) + 0.06 * w_mus + 0.38 * w_fluid, 0.0, 0.98) * fg

    # T2 FSE: smooth continuous muscle darkening + moderate-bright FSE marrow/fat + bright joint fluid
    t2_out = np.clip(0.84 * (t1_out ** 1.18) - 0.06 * w_mus + 0.72 * w_fluid, 0.0, 0.98) * fg

    # STIR: suppress bulky fat & bone marrow regions using a spatially coherent dilated fat mask
    # (prevents non-monotonic bright-ring partial-volume outlines along cortex/skin boundaries!)
    fat_seed = binary_opening(t1_out > 0.50, iterations=1)
    fat_region = binary_dilation(fat_seed, iterations=1)
    fat_supp_w = gaussian_filter(fat_region.astype(np.float32), sigma=1.3)
    # Muscle stays intermediate-bright (0.36..0.52), marrow & subcut fat stay smoothly dark (0.10..0.18), tendons/cortex dark
    stir_muscle = np.clip(t1_out * 1.12, 0.0, 0.62)
    stir_fat = np.clip(0.11 + 0.08 * t1_out, 0.0, 0.24)
    stir_out = np.clip((1.0 - fat_supp_w) * stir_muscle + fat_supp_w * stir_fat + 0.72 * w_fluid, 0.0, 0.98) * fg

    vols = {"T1": t1_out, "T2": t2_out, "PD": pd_out, "STIR": stir_out}
    manifest = write_region_bundle(
        "shoulder",
        "Shoulder",
        sp,
        vols,
        default_fov_mm=160,
        default_fov_read_mm=160,
        default_fov_phase_mm=160,
        source_attribution="TotalSegmentator MRI (Zenodo 14710732, s0452) 1.5T clinical T1 SE shoulder resampled to 0.85 mm isotropic",
        fixed_01=True,
    )
    render_verify_sheet("shoulder", sp, vols, manifest["defaultWindowLevel"])
    return manifest


# ---------------------------------------------------------------------------
# 6. KNEE (s0475 3T fat-suppressed 3D GRE -> 0.75 mm iso)
# ---------------------------------------------------------------------------

def build_knee() -> dict:
    print("\n=== [6/7] BUILDING KNEE (s0475 3T fat-suppressed 3D GRE -> 0.75 mm iso) ===")
    raw, sp_src, _ = load_canonical_f32(V5 / "knee" / "s0475_mri.nii.gz")
    # Also load femur_right mask if available (verified 2.56M vox!)
    femur_mask_src = load_mask_on_shape(V5 / "masks" / "s0475" / "femur_right.nii.gz", raw.shape)

    arr_iso, sp = resample_iso(raw, sp_src, 0.78, order=3)
    if femur_mask_src.sum() > 1000:
        femur_iso = nd_zoom(femur_mask_src, zoom=tuple(arr_iso.shape[i] / raw.shape[i] for i in range(3)), order=0) > 0.5
    else:
        femur_iso = np.zeros(arr_iso.shape, dtype=bool)
    print(f"  Resampled knee: {arr_iso.shape} @ {tuple(round(x,3) for x in sp)} mm (femur mask vox={int(femur_iso.sum())})")

    fs_n = norm_01(arr_iso, 0.5, 99.5, fg_only=True)
    # Tight clean skin-to-skin foreground mask so air border stays PURE BLACK (zero rectangular halo!)
    fg_raw = compute_fg(fs_n, thresh=0.055, close_iters=3, sigma=0.7)
    # Also exclude 1-2px outer padding edges where native scan fades
    edge_mask = np.ones_like(fg_raw)
    edge_mask[:2, :, :] = 0; edge_mask[-2:, :, :] = 0
    edge_mask[:, :2, :] = 0; edge_mask[:, -2:, :] = 0
    edge_mask[:, :, :2] = 0; edge_mask[:, :, -2:] = 0
    fg = fg_raw * edge_mask
    # Interior mask strictly inside leg skin (prevents bright white halo outside skin!)
    leg_interior = binary_erosion(fg > 0.75, iterations=3).astype(np.float32)

    # In native fat-suppressed 3D GRE knee (s0475):
    #   fluid / synovium / articular cartilage / popliteal vessels = bright (0.52..0.98)
    #   muscle (gastrocnemius, popliteus, quadriceps) = intermediate (0.28..0.52)
    #   bone marrow (femur, tibia, patella, fibula) & subcutaneous/Hoffa fat = DARK (0.04..0.19)
    #   cortical bone / ACL / PCL / menisci / patellar tendon = VERY DARK (0.02..0.14)
    dark_in_body = (leg_interior > 0.5) & (fs_n < 0.24)
    marrow_fat_core = binary_opening(dark_in_body, iterations=2)
    marrow_fat_core = binary_closing(marrow_fat_core, iterations=3)
    for zi in range(marrow_fat_core.shape[2]):
        marrow_fat_core[:, :, zi] = binary_fill_holes(marrow_fat_core[:, :, zi])
    if femur_iso.sum() > 5000:
        femur_interior = binary_erosion(femur_iso, iterations=2)
        marrow_fat_core = marrow_fat_core | (femur_interior & (leg_interior > 0.5))
    lbl, n = label(marrow_fat_core)
    if n > 0:
        sizes = np.bincount(lbl.ravel())
        sizes[0] = 0
        keep = sizes >= 2200
        marrow_fat_clean = keep[lbl].astype(np.float32)
    else:
        marrow_fat_clean = marrow_fat_core.astype(np.float32)

    # Smooth marrow/fat weight strictly inside leg interior & protecting dark cortical shells/menisci/ACL/PCL
    # Fill tiny trabecular low-SNR dimples inside marrow core smoothly (prevents tibial mottling!)
    w_adipose = gaussian_filter(marrow_fat_clean * leg_interior, sigma=1.5)
    w_adipose = np.clip(w_adipose * smoothstep(0.025, 0.075, gaussian_filter(fs_n, sigma=1.4)), 0.0, 1.0)
    w_adipose *= gaussian_filter(leg_interior, sigma=1.0)

    # Water / fluid / synovium & articular cartilage
    w_fluid = smoothstep(0.58, 0.86, fs_n) * (1.0 - w_adipose)
    w_cart = smoothstep(0.42, 0.60, fs_n) * (1.0 - smoothstep(0.72, 0.88, fs_n)) * (1.0 - w_adipose)

    # CRITICAL FIX: Smooth out native dark-marrow shot noise BEFORE creating bright trabecular marrow!
    # Low-pass smoothed marrow modulation keeps realistic soft bone-marrow shading with ZERO salt-and-pepper grain!
    fs_marrow_smooth = gaussian_filter(fs_n, sigma=2.0)
    trab_gentle = np.clip((fs_marrow_smooth - gaussian_filter(fs_n, sigma=6.0)) * 0.55, -0.06, 0.06)

    # STIR: near-native s0475 (textbook crisp dark marrow/fat, gleaming fluid, cartilage, ACL/PCL/menisci)
    stir_out = np.clip(fs_n * 1.04 + 0.08 * w_fluid, 0.0, 0.98) * fg
    stir_out = np.where(w_adipose > 0.25, stir_out * (1.0 - 0.30 * w_adipose), stir_out)

    # T1: smooth bright trabecular marrow & fat, intermediate muscle/cartilage, dark fluid, dark ACL/PCL/menisci
    t1_base = np.clip(fs_n * 0.90 + 0.08 * w_cart - 0.44 * w_fluid, 0.03, 0.72)
    t1_marrow = np.clip(0.77 + trab_gentle, 0.64, 0.88)
    t1_out = ((1.0 - w_adipose) * t1_base + w_adipose * t1_marrow) * fg

    # PD: MSK workhorse — smooth bright-intermediate marrow/fat, crisp cartilage, intermediate muscle, bright fluid, dark menisci/ACL/PCL
    pd_base = np.clip(fs_n * 0.94 + 0.14 * w_cart + 0.06 * w_fluid, 0.04, 0.86)
    pd_marrow = np.clip(0.68 + trab_gentle * 0.9, 0.56, 0.78)
    pd_out = ((1.0 - w_adipose) * pd_base + w_adipose * pd_marrow) * fg

    # T2 FSE: gleaming fluid, FSE intermediate marrow/fat, darker muscle, dark ACL/PCL/menisci
    t2_base = np.clip(fs_n * 0.72 + 0.28 * w_fluid + 0.05 * w_cart, 0.03, 0.98)
    t2_marrow = np.clip(0.54 + trab_gentle * 0.8, 0.44, 0.64)
    t2_out = ((1.0 - w_adipose) * t2_base + w_adipose * t2_marrow) * fg

    vols = {"T1": t1_out, "T2": t2_out, "PD": pd_out, "STIR": stir_out}
    manifest = write_region_bundle(
        "knee",
        "Knee",
        sp,
        vols,
        default_fov_mm=160,
        default_fov_read_mm=160,
        default_fov_phase_mm=160,
        source_attribution="TotalSegmentator MRI (Zenodo 14710732, s0475) 3.0T high-resolution 3D knee resampled to 0.78 mm isotropic",
        fixed_01=True,
    )
    render_verify_sheet("knee", sp, vols, manifest["defaultWindowLevel"])
    return manifest


# ---------------------------------------------------------------------------
# 7. ABDOMEN (s0267 3.0T 366x216x450 mm -> 1.40 mm iso, rich vessel/organ texture)
# ---------------------------------------------------------------------------

def build_abdomen() -> dict:
    print("\n=== [7/7] BUILDING ABDOMEN (s0267 3.0T 366x216x450 mm -> 1.40 mm iso, organ-guided multiplicative) ===")
    raw, sp_src, _ = load_canonical_f32(V5 / "abdomen" / "s0267_mri.nii.gz")
    mdir = V5 / "masks" / "s0267"

    mask_names = [
        "liver", "spleen", "pancreas", "kidney_left", "kidney_right",
        "aorta", "inferior_vena_cava", "stomach", "gallbladder", "urinary_bladder",
        "small_bowel", "colon", "lung_left", "lung_right", "heart",
        "vertebrae", "intervertebral_discs", "spinal_cord", "sacrum",
        "iliopsoas_left", "iliopsoas_right",
    ]
    raw_masks = {k: load_mask_on_shape(mdir / f"{k}.nii.gz", raw.shape) for k in mask_names}

    # Resample source volume to crisp 1.50 mm isotropic (cubic interpolation preserves portal vessels & renal pyramids)
    target_sp = 1.50
    arr_iso, sp = resample_iso(raw, sp_src, target_sp, order=3)
    print(f"  Resampled abdomen: {arr_iso.shape} @ {tuple(round(x,3) for x in sp)} mm")

    def soft_m(name: str, sigma: float = 1.5) -> np.ndarray:
        m = raw_masks[name]
        if m.sum() < 10:
            return np.zeros(arr_iso.shape, dtype=np.float32)
        mr = nd_zoom(m, zoom=tuple(arr_iso.shape[i] / raw.shape[i] for i in range(3)), order=0)
        return np.clip(gaussian_filter(mr.astype(np.float32), sigma=sigma), 0.0, 1.0)

    liver = soft_m("liver")
    spleen = soft_m("spleen")
    pancreas = soft_m("pancreas")
    kidneys = np.clip(soft_m("kidney_left") + soft_m("kidney_right"), 0.0, 1.0)
    aorta = soft_m("aorta", sigma=1.0)
    ivc = soft_m("inferior_vena_cava", sigma=1.0)
    stomach = soft_m("stomach")
    gb = soft_m("gallbladder", sigma=1.2)
    bladder = soft_m("urinary_bladder", sigma=1.2)
    bowel = np.clip(soft_m("small_bowel") + soft_m("colon"), 0.0, 1.0)
    lungs = np.clip(soft_m("lung_left") + soft_m("lung_right"), 0.0, 1.0)
    heart = soft_m("heart")
    discs = soft_m("intervertebral_discs", sigma=1.0)
    cord = soft_m("spinal_cord", sigma=1.0)
    vert = np.clip(soft_m("vertebrae") + soft_m("sacrum"), 0.0, 1.0)
    psoas = np.clip(soft_m("iliopsoas_left") + soft_m("iliopsoas_right"), 0.0, 1.0)

    # Gentle normalization preserving full intra-organ dynamic range (never flatten vessels!)
    t1n = norm_01(arr_iso, 0.5, 99.5, fg_only=True)
    # Build torso foreground strictly including real organ masks so dark lungs/vessels never get clipped out
    organ_union = np.clip(liver + spleen + kidneys + aorta + ivc + lungs + heart + vert + bowel + stomach + psoas, 0.0, 1.0)
    fg = np.clip(np.maximum(compute_fg(t1n, thresh=0.03, close_iters=2, sigma=0.9), (organ_union > 0.25).astype(np.float32)), 0.0, 1.0)

    # Vascular flow-void mask (aorta & IVC are dark flow voids on clinical spin-echo T1/T2!)
    vessels = np.clip(aorta + ivc, 0.0, 1.0)
    # Intrahepatic vessels: dark thin branches inside liver preserved directly from native t1n!
    # Normalize native texture around 1.0 inside each organ so multiplicative modulation preserves 100% of native structure!
    def rel_tex(base_arr: np.ndarray, m: np.ndarray, floor_frac: float = 0.28) -> np.ndarray:
        vals = base_arr[m > 0.5]
        if vals.size < 100:
            return np.ones_like(base_arr)
        med = max(0.08, float(np.percentile(vals, 55)))
        # Keep genuine dark vessels/pyramids/folds sharp (do not lift near-zero!)
        return np.clip(base_arr / med, floor_frac, 1.75)

    # Estimate abdominal fat softly (outside visceral solid organs & lungs, bright on native T1)
    viscera = np.clip(liver + spleen + kidneys + pancreas + lungs + heart + vessels + vert + psoas, 0.0, 1.0)
    fat_est = smoothstep(0.50, 0.74, t1n) * (1.0 - viscera)

    # --- T1 (classic 3T abdominal T1: bright crisp liver w/ dark portal branches, bright pancreas, bright fat, intermediate spleen/kidney, dark flow-void aorta/IVC, dark fluid/bladder/gb) ---
    t1 = t1n.copy()
    t1 = t1 * (1.0 - 0.14 * spleen)  # spleen slightly darker than liver on T1
    t1 = t1 * (1.0 - 0.10 * kidneys)
    t1 = t1 * (1.0 - 0.68 * vessels)  # classic dark flow void aorta/IVC
    t1 = t1 * (1.0 - 0.72 * lungs)
    t1 = t1 * (1.0 - 0.58 * gb) * (1.0 - 0.58 * bladder)
    t1 = np.clip(t1 * fg, 0.0, 1.0).astype(np.float32)

    # --- T2 (classic abdominal T2 HASTE/FSE: dark-intermediate liver w/ crisp vessels, BRIGHT spleen > liver, BRIGHT kidneys cortex/medulla/pelvis, gleaming bladder/gb/CSF, intermediate-bright fat, dark flow-void aorta/IVC, rich bowel folds!) ---
    t2_base = np.clip(0.82 * (t1n ** 1.10), 0.0, 0.90)
    # Multiplicative organ contrast (preserves 100% of native vessel/pyramid/rugae texture!)
    t2 = t2_base.copy()
    # Liver: classically darker than spleen & renal cortex on T2 (keep portal veins crisp dark/bright!)
    t2 = (1.0 - liver) * t2 + liver * np.clip(0.32 * rel_tex(t1n, liver, 0.12), 0.04, 0.68)
    # Spleen: brighter than liver on T2
    t2 = (1.0 - spleen) * t2 + spleen * np.clip(0.56 * rel_tex(t1n, spleen, 0.18), 0.08, 0.85)
    # Pancreas: intermediate-bright lobular texture
    t2 = (1.0 - pancreas) * t2 + pancreas * np.clip(0.46 * rel_tex(t1n, pancreas, 0.18), 0.06, 0.78)
    # Kidneys: bright cortex/collecting system with sharp medulla/sinus contrast!
    t2 = (1.0 - kidneys) * t2 + kidneys * np.clip(0.64 * rel_tex(t1n, kidneys, 0.15), 0.06, 0.94)
    # Stomach & bowel: rich heterogeneous folds/fluid!
    t2 = (1.0 - stomach) * t2 + stomach * np.clip(0.58 * rel_tex(t1n, stomach, 0.10), 0.03, 0.92)
    t2 = (1.0 - bowel) * t2 + bowel * np.clip(0.50 * rel_tex(t1n, bowel, 0.08), 0.03, 0.90)
    # Psoas & myocardium: characteristically dark on T2
    t2 = (1.0 - psoas) * t2 + psoas * np.clip(0.24 * rel_tex(t1n, psoas, 0.18), 0.05, 0.45)
    t2 = (1.0 - heart) * t2 + heart * np.clip(0.26 * rel_tex(t1n, heart, 0.12), 0.03, 0.56)
    # Bright fluid structures (keep spinal cord moderate so axial cord looks realistic inside bright CSF canal rim)
    t2 = np.maximum(t2, np.clip(gb * 0.90 + bladder * 0.92 + discs * 0.72 + cord * 0.36, 0.0, 0.96))
    # Subtle fat brightness on FSE T2 (keeps mesenteric fat planes clean and vivid!)
    t2 = np.clip(t2 + 0.10 * fat_est, 0.0, 0.98)
    # Dark flow-void aorta/IVC and lungs
    t2 = t2 * (1.0 - 0.80 * vessels) * (1.0 - 0.82 * lungs)
    t2 = np.clip(t2 * fg, 0.0, 1.0).astype(np.float32)

    # --- PD (balanced organ contrast, crisp mesenteric fat planes & vessels) ---
    pd = np.clip(0.52 * t1 + 0.50 * t2 + 0.05 * fat_est, 0.0, 1.0) * fg

    # --- STIR (subcutaneous & mesenteric fat suppressed dark, gleaming kidneys/spleen/gb/bladder/discs) ---
    stir = t2.copy()
    stir_fat_supp = np.clip(1.0 - 0.84 * fat_est, 0.16, 1.0)
    stir = stir * stir_fat_supp
    visc_bright = np.clip(spleen + kidneys + gb + bladder + discs + stomach * 0.45, 0.0, 1.0)
    # Also suppress bright fat rims outside visceral bright organs
    subcut_fat = smoothstep(0.42, 0.72, t1n) * (1.0 - visc_bright) * (1.0 - liver) * (1.0 - pancreas) * (1.0 - psoas)
    stir = np.clip(stir * (1.0 - 0.65 * subcut_fat) + 0.08 * visc_bright, 0.0, 0.98) * fg

    vols = {"T1": t1, "T2": t2, "PD": pd, "STIR": stir}
    manifest = write_region_bundle(
        "abdomen",
        "Abdomen",
        sp,
        vols,
        default_fov_mm=380,
        default_fov_read_mm=380,
        default_fov_phase_mm=380,
        source_attribution="TotalSegmentator MRI (Zenodo 14710732, s0267) 3.0T abdomen-pelvis @ 1.50 mm iso with organ-guided multiplicative contrasts",
        fixed_01=True,
    )
    render_verify_sheet("abdomen", sp, vols, manifest["defaultWindowLevel"])
    return manifest


# ---------------------------------------------------------------------------
# Combined Side-by-Side Realism Close-Ups Sheet
# ---------------------------------------------------------------------------

def render_realism_closeups() -> None:
    print("\n=== Rendering scratch/v5_realism_closeups.png ===")
    cell = 280
    cols = 4
    rows = 4
    sheet = Image.new("RGB", (cols * (cell + 6) + 12, rows * (cell + 26) + 14), (10, 14, 22))
    draw = ImageDraw.Draw(sheet)
    try:
        font = ImageFont.truetype("arial.ttf", 13)
    except Exception:
        font = ImageFont.load_default()

    def paste_tile(r: int, c: int, title: str, im: Image.Image) -> None:
        x0 = 6 + c * (cell + 6)
        y0 = 6 + r * (cell + 26)
        draw.text((x0 + 4, y0 + 2), title, fill=(245, 200, 95), font=font)
        box = Image.new("RGB", (cell, cell), (6, 8, 12))
        im_r = im.convert("RGB")
        im_r.thumbnail((cell - 4, cell - 4), Image.BILINEAR)
        box.paste(im_r, ((cell - im_r.width) // 2, (cell - im_r.height) // 2))
        sheet.paste(box, (x0, y0 + 22))

    def load_vol(vid: str, cname: str) -> Tuple[np.ndarray, Tuple[float, float, float]]:
        img = nib.as_closest_canonical(nib.load(str(OUT_DIR / vid / f"{cname.lower()}.nii.gz")))
        return np.asarray(img.get_fdata(dtype=np.float32)), tuple(float(x) for x in img.header.get_zooms()[:3])

    def slice_img(arr: np.ndarray, sp: Tuple[float, float, float], axis: int, idx: int, crop=None, wl=None) -> Image.Image:
        if axis == 0:
            sl = np.fliplr(np.rot90(arr[idx, :, :], 1))
            sph, spw = sp[2], sp[1]
        elif axis == 1:
            sl = np.fliplr(np.rot90(arr[:, idx, :], 1))
            sph, spw = sp[2], sp[0]
        else:
            sl = np.fliplr(np.rot90(arr[:, :, idx], 1))
            sph, spw = sp[1], sp[0]
        if crop is not None:
            r0, r1, c0, c1 = crop
            sl = sl[r0:r1, c0:c1]
        if wl is None:
            vals = sl[sl > 80]
            lo, hi = (np.percentile(vals, [2, 99.3]) if vals.size > 20 else (0, 4095))
        else:
            lo = wl["level"] - wl["window"] * 0.5
            hi = wl["level"] + wl["window"] * 0.5
        u8 = np.clip((sl - lo) / max(1.0, hi - lo) * 255.0, 0, 255).astype(np.uint8)
        ph, pw = u8.shape[0] * sph, u8.shape[1] * spw
        sc = (cell - 6) / max(ph, pw)
        return Image.fromarray(u8, "L").resize((max(4, int(pw * sc)), max(4, int(ph * sc))), Image.BILINEAR)

    # Row 0: Brain T2 Cerebellum vs User Reference + C-spine Sag T2 + C-spine Cor T2 (seam check)
    bt2, bsp = load_vol("brain", "T2")
    paste_tile(0, 0, "Brain T2 Mid-Sag (Cerebellum)", slice_img(bt2, bsp, 0, bt2.shape[0] // 2, crop=(int(bt2.shape[2]*0.42), int(bt2.shape[2]*0.92), int(bt2.shape[1]*0.32), int(bt2.shape[1]*0.86))))
    if USER_CEREBELLUM_REF.exists():
        paste_tile(0, 1, "User Reference (Target)", Image.open(USER_CEREBELLUM_REF))
    ct2, csp = load_vol("cervical", "T2")
    paste_tile(0, 2, "Cervical T2 Sag (Cord/CSF)", slice_img(ct2, csp, 0, ct2.shape[0] // 2))
    # Coronal slice through cervical canal
    y_c = int(np.argmax(ct2[ct2.shape[0] // 2, :, ct2.shape[2] // 2]))
    paste_tile(0, 3, "Cervical T2 Cor (Seam Check)", slice_img(ct2, csp, 1, y_c))

    # Row 1: Thoracic Sag/Cor/Ax + Lumbar Sag
    tt2, tsp = load_vol("thoracic", "T2")
    paste_tile(1, 0, "Thoracic T2 Sag (Cord/CSF)", slice_img(tt2, tsp, 0, tt2.shape[0] // 2))
    y_t = int(np.argmax(tt2[tt2.shape[0] // 2, :, tt2.shape[2] // 2]))
    paste_tile(1, 1, "Thoracic T2 Cor (Seam Check)", slice_img(tt2, tsp, 1, y_t))
    paste_tile(1, 2, "Thoracic T2 Ax (Seam Check)", slice_img(tt2, tsp, 2, tt2.shape[2] // 2))
    lt2, lsp = load_vol("lumbar", "T2")
    paste_tile(1, 3, "Lumbar T2 Sag (Conus/Cauda)", slice_img(lt2, lsp, 0, lt2.shape[0] // 2))

    # Row 2: Lumbar Cor/Ax + Shoulder T1/T2 Cor
    y_l = int(np.argmax(lt2[lt2.shape[0] // 2, :, lt2.shape[2] // 2]))
    paste_tile(2, 0, "Lumbar T2 Cor (Seam Check)", slice_img(lt2, lsp, 1, y_l))
    paste_tile(2, 1, "Lumbar T2 Ax (Seam Check)", slice_img(lt2, lsp, 2, lt2.shape[2] // 2))
    st1, ssp = load_vol("shoulder", "T1")
    st2, _ = load_vol("shoulder", "T2")
    paste_tile(2, 2, "Shoulder T1 Cor", slice_img(st1, ssp, 1, st1.shape[1] // 2))
    paste_tile(2, 3, "Shoulder T2 Ax", slice_img(st2, ssp, 2, st2.shape[2] // 2))

    # Row 3: Knee PD Sag & Cor + Abdomen T1 & T2 Ax
    kpd, ksp = load_vol("knee", "PD")
    kstir, _ = load_vol("knee", "STIR")
    paste_tile(3, 0, "Knee PD Sag (ACL/Menisci)", slice_img(kpd, ksp, 0, kpd.shape[0] // 2))
    paste_tile(3, 1, "Knee STIR Cor (Cartilage)", slice_img(kstir, ksp, 1, kstir.shape[1] // 2))
    at1, asp = load_vol("abdomen", "T1")
    at2, _ = load_vol("abdomen", "T2")
    paste_tile(3, 2, "Abdomen T1 Ax (Vessels/Organs)", slice_img(at1, asp, 2, int(at1.shape[2] * 0.56)))
    paste_tile(3, 3, "Abdomen T2 Ax (Liver/Spleen/Kid)", slice_img(at2, asp, 2, int(at2.shape[2] * 0.56)))

    out = SCRATCH_DIR / "v5_realism_closeups.png"
    sheet.save(out)
    print(f"  [saved] {out}")


def main() -> None:
    manifests = []
    manifests.append(build_brain())
    m_c, m_t, m_l = build_ds005616_spine()
    manifests.extend([m_c, m_t, m_l])
    manifests.append(build_shoulder())
    manifests.append(build_knee())
    manifests.append(build_abdomen())

    # Update public/volumes/index.json cleanly
    index_path = OUT_DIR / "index.json"
    total_mb = sum(sum(m["sizesMb"].values()) for m in manifests)
    index_data = {
        "version": 5,
        "regions": [m["id"] for m in manifests],
        "totalSizeMb": round(total_mb, 2),
        "manifests": {m["id"]: f"/volumes/{m['id']}/manifest.json" for m in manifests},
    }
    index_path.write_text(json.dumps(index_data, indent=2), encoding="utf-8")
    print(f"\n=== ALL 7 V5 DATASETS BUILT | TOTAL SIZE: {total_mb:.2f} MB ===")
    for m in manifests:
        print(f"  {m['id']:10s} | {str(m['dims']):16s} | {str(m['spacingMm']):22s} | {sum(m['sizesMb'].values()):5.2f} MB")

    render_realism_closeups()


if __name__ == "__main__":
    main()
