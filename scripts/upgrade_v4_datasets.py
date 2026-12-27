#!/usr/bin/env python3
"""
upgrade_v4_datasets.py
Upgrades real clinical 3D MRI volumes and builds true opposing multi-tissue
T1 / T2 / PD / STIR contrast volumes across:
  - cervical  (s0283: 0.875x0.90x0.875 mm MAGNETOM Vida head-neck, sharp brainstem, C1-T3, discs, cord, shoulders)
  - lumbar    (s0237: 1.47x1.50x1.47 mm MAGNETOM Vida abdomen-pelvis, sharp T12-L5-S1, discs, cord, kidneys, liver, sacrum, full 360 oval, zero aortic bolus)
  - thoracic  (s0175 Z-eq, torso-isolated, dark flow-void aorta/IVC, full multi-tissue contrast)
  - abdomen   (s0175 Z-eq, torso-isolated, mid-lungs through full pelvis, dark flow-void aorta/IVC, true liver/spleen/kidney/fluid/fat T1 vs T2 vs PD vs STIR)
  - knee      (cached living-human effusion 4-series fusion with sharper T1 vs T2 vs PD vs STIR contrast)
Brain verified volumes remain untouched.
"""

from __future__ import annotations

import json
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
    gaussian_filter1d,
    label,
)

ROOT_DIR = Path(__file__).resolve().parent.parent
CACHE_DIR = Path(__file__).resolve().parent / ".cache"
V3_DIR = CACHE_DIR / "v3"
V4_DIR = CACHE_DIR / "v4"
OUT_DIR = ROOT_DIR / "public" / "volumes"
PREVIEW_DIR = Path(__file__).resolve().parent / "verify_previews"
PREVIEW_DIR.mkdir(parents=True, exist_ok=True)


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


def compute_fg(ref_norm: np.ndarray, thresh: float = 0.035) -> np.ndarray:
    mask = ref_norm > thresh
    mask = binary_closing(mask, iterations=2)
    for z in range(mask.shape[2]):
        mask[:, :, z] = binary_fill_holes(mask[:, :, z])
    mask = binary_dilation(mask, iterations=1)
    soft = gaussian_filter(mask.astype(np.float32), sigma=0.7)
    return np.clip(soft * 1.4, 0.0, 1.0).astype(np.float32)


def world_grid_rect(
    w_min: np.ndarray,
    w_max: np.ndarray,
    target_spacing: float,
    max_dims: Tuple[int, int, int],
) -> Tuple[Tuple[int, int, int], float, np.ndarray]:
    ext = w_max - w_min
    sp = float(target_spacing)
    dims = np.ceil(ext / sp).astype(int) + 1
    while any(int(dims[i]) > max_dims[i] for i in range(3)):
        sp *= 1.04
        dims = np.ceil(ext / sp).astype(int) + 1
    center = 0.5 * (w_min + w_max)
    aff = np.eye(4, dtype=np.float64)
    aff[0, 0] = sp
    aff[1, 1] = sp
    aff[2, 2] = sp
    aff[:3, 3] = center - sp * (dims - 1) * 0.5
    return (int(dims[0]), int(dims[1]), int(dims[2])), float(sp), aff


def resample_to_grid(src_img, out_shape: Tuple[int, int, int], out_aff: np.ndarray, order: int = 1) -> np.ndarray:
    src_data = np.nan_to_num(np.asarray(src_img.get_fdata(dtype=np.float32), dtype=np.float32))
    mat = np.linalg.inv(src_img.affine) @ out_aff
    out = affine_transform(
        src_data,
        matrix=mat[:3, :3],
        offset=mat[:3, 3],
        output_shape=out_shape,
        order=order,
        mode="constant",
        cval=0.0,
        prefilter=False,
    )
    return np.clip(out.astype(np.float32), 0.0, None)


def load_mask(masks_dir: Path, name: str, shape: Tuple[int, int, int], grid_aff: np.ndarray, blur: float = 0.6) -> np.ndarray:
    p = masks_dir / f"{name}.nii.gz"
    if not p.exists():
        return np.zeros(shape, dtype=np.float32)
    im = nib.as_closest_canonical(nib.load(str(p)))
    m = resample_to_grid(im, shape, grid_aff, order=1)
    m = np.clip(m, 0.0, 1.0)
    if blur > 0:
        m = gaussian_filter(m, sigma=blur)
    return np.clip(m, 0.0, 1.0).astype(np.float32)


def local_micro_texture(vol_01: np.ndarray, sigma: float = 2.6) -> np.ndarray:
    """Extract normalized real voxel micro-texture around 1.0 so organ contrast shifts keep authentic internal detail."""
    sm = gaussian_filter(vol_01, sigma=sigma)
    ratio = vol_01 / np.maximum(sm, 0.06)
    return np.clip(ratio, 0.58, 1.42).astype(np.float32)


def scale_to_i16(arr: np.ndarray, fixed_01: bool = True) -> Tuple[np.ndarray, int, int]:
    clean = np.nan_to_num(arr, nan=0.0, posinf=0.0, neginf=0.0)
    nz = clean[clean > 1e-4]
    if nz.size < 100:
        return np.zeros(clean.shape, dtype=np.int16), 2000, 1000
    if fixed_01:
        lo, hi = 0.0, 1.0
    else:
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
    aff[:3, 3] = [
        -sp * (vol_i16.shape[0] - 1) * 0.5,
        -sp * (vol_i16.shape[1] - 1) * 0.5,
        -sp * (vol_i16.shape[2] - 1) * 0.5,
    ]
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
    cw, ch, pad, hh = 300, 300, 10, 26
    canvas = Image.new("RGB", (cols * (cw + pad) + pad, rows * (ch + hh + pad) + pad), (11, 15, 23))
    draw = ImageDraw.Draw(canvas)
    font = ImageFont.load_default()

    def mk(arr2d: np.ndarray) -> Image.Image:
        u8 = (np.clip(arr2d / 4095.0, 0.0, 1.0) * 255.0).astype(np.uint8)
        im = Image.fromarray(u8, mode="L").convert("RGB")
        w, h = im.size
        s = min(cw / max(w, 1), ch / max(h, 1))
        nw, nh = max(1, int(round(w * s))), max(1, int(round(h * s)))
        im = im.resize((nw, nh), Image.Resampling.BICUBIC)
        bg = Image.new("RGB", (cw, ch), (0, 0, 0))
        bg.paste(im, ((cw - nw) // 2, (ch - nh) // 2))
        return bg

    for r, c in enumerate(labels):
        vol = vols[c]
        nx, ny, nz = vol.shape
        sag = vol[nx // 2, ::-1, ::-1].T
        cor = vol[::-1, int(ny * 0.44), ::-1].T
        axi = vol[::-1, ::-1, nz // 2].T
        for col, (pn, sl) in enumerate([("Mid-Sag", sag), ("Cor", cor), ("Mid-Ax", axi)]):
            x0 = pad + col * (cw + pad)
            y0 = pad + r * (ch + hh + pad)
            draw.text(
                (x0 + 4, y0 + 6),
                f"{region.upper()} | {c} | {pn} ({round(nx*sp)}x{round(ny*sp)}x{round(nz*sp)}mm)",
                fill=(245, 190, 80),
                font=font,
            )
            canvas.paste(mk(sl), (x0, y0 + hh))
    out = PREVIEW_DIR / f"{region}_verify.png"
    canvas.save(out)
    print(f"  [preview] {out}", flush=True)
    return out


def finalize(
    region: str,
    label_txt: str,
    raw_vols: Dict[str, np.ndarray],
    sp: float,
    contrasts: List[str],
    source_attribution: str,
    default_fov_read: int,
    default_fov_phase: int,
) -> dict:
    rdir = OUT_DIR / region
    rdir.mkdir(parents=True, exist_ok=True)
    files_map, wl_map, i16_vols, sizes_mb = {}, {}, {}, {}
    dims = None
    for c in contrasts:
        vi16, w, l = scale_to_i16(raw_vols[c], fixed_01=True)
        dims = [int(x) for x in vi16.shape]
        fn = f"{c.lower()}.nii.gz"
        mb = save_vol(vi16, sp, rdir / fn)
        files_map[c] = f"/volumes/{region}/{fn}"
        wl_map[c] = {"window": w, "level": l}
        i16_vols[c] = vi16
        sizes_mb[c] = round(mb, 2)
        print(f"  [saved] {region}/{fn} ({mb:.2f} MB, dims={dims}, sp={sp:.2f} mm)", flush=True)

    save_verify_png(region, i16_vols, sp, contrasts)
    manifest = {
        "id": region,
        "label": label_txt,
        "dims": dims,
        "spacingMm": [round(sp, 4)] * 3,
        "extentMm": [round(dims[i] * sp, 2) for i in range(3)],
        "defaultFovMm": int(round(0.5 * (default_fov_read + default_fov_phase))),
        "defaultFovReadMm": default_fov_read,
        "defaultFovPhaseMm": default_fov_phase,
        "contrasts": contrasts,
        "files": files_map,
        "sizesMb": sizes_mb,
        "defaultWindowLevel": wl_map,
        "sourceAttribution": source_attribution,
    }
    (rdir / "manifest.json").write_text(json.dumps(manifest, indent=2))
    return manifest


def blend_tissue(
    targets: Tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray],
    mask: np.ndarray,
    val_t1: float | np.ndarray,
    val_t2: float | np.ndarray,
    val_pd: float | np.ndarray,
    val_stir: float | np.ndarray,
    strength: float = 0.88,
) -> Tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    t1, t2, pd, stir = targets
    w = np.clip(mask * strength, 0.0, 1.0)
    t1 = t1 * (1.0 - w) + val_t1 * w
    t2 = t2 * (1.0 - w) + val_t2 * w
    pd = pd * (1.0 - w) + val_pd * w
    stir = stir * (1.0 - w) + val_stir * w
    return t1, t2, pd, stir


def isolate_torso(vol: np.ndarray, sp: float, max_half_x_mm: float = 178.0, keep_shoulders: bool = False) -> np.ndarray:
    """Remove detached forearms/arms outside the torso oval using per-slice 2D largest connected component."""
    nx, ny, nz = vol.shape
    cx = (nx - 1) * 0.5
    xs = (np.arange(nx, dtype=np.float32) - cx) * sp
    x_mask = np.abs(xs) <= max_half_x_mm
    trimmed = vol.copy()
    trimmed[~x_mask, :, :] = 0.0

    nz_vals = trimmed[trimmed > 1e-3]
    thr = float(np.percentile(nz_vals, 10)) if nz_vals.size > 100 else 0.06
    level_thr = max(0.08, thr * 1.1)

    keep = np.zeros((nx, ny, nz), dtype=bool)
    shoulder_z = int(nz * 0.72)
    for z in range(nz):
        sl = trimmed[:, :, z]
        bw2d = sl > level_thr
        if not np.any(bw2d):
            continue
        if not keep_shoulders or z < shoulder_z:
            opened = binary_opening(bw2d, iterations=3)
            src_cc = opened if np.any(opened) else bw2d
            lbl, num = label(src_cc)
            if num > 1:
                counts = np.bincount(lbl.ravel())
                counts[0] = 0
                comp = lbl == int(np.argmax(counts))
            else:
                comp = src_cc
            comp = binary_fill_holes(comp)
            comp = binary_dilation(comp, iterations=3)
            keep[:, :, z] = comp
        else:
            comp = binary_fill_holes(bw2d)
            comp = binary_dilation(comp, iterations=2)
            keep[:, :, z] = comp

    soft = np.clip(gaussian_filter(keep.astype(np.float32), sigma=0.7) * 1.35, 0.0, 1.0)
    return trimmed * soft


def equalize_s0175_z_stations(img: nib.Nifti1Image) -> nib.Nifti1Image:
    data = np.nan_to_num(img.get_fdata(dtype=np.float32), nan=0.0).copy()
    nx, ny, nz = data.shape
    cx, cy = nx // 2, ny // 2
    sx_half = max(10, int(round(85.0 / abs(img.affine[0, 0]))))
    sy_half = max(10, int(round(90.0 / abs(img.affine[1, 1]))))
    x0, x1 = max(0, cx - sx_half), min(nx, cx + sx_half)
    y0, y1 = max(0, cy - sy_half), max(1, cy - int(round(0.12 * sy_half)))

    for z in range(nz):
        sl = data[:, :, z]
        fg = sl[sl > 10.0]
        if fg.size > 500:
            cap = float(np.percentile(fg, 99.3))
            if cap > 20.0:
                hi_mask = sl > cap
                if np.any(hi_mask):
                    sl[hi_mask] = cap + 0.18 * (sl[hi_mask] - cap)

    prof = np.zeros(nz, dtype=np.float32)
    for z in range(nz):
        sl = data[x0:x1, y0:y1, z]
        fg = sl[sl > 20.0]
        prof[z] = float(np.percentile(fg, 65)) if fg.size > 100 else 0.0

    steps = [0]
    for z in range(1, nz):
        if prof[z] > 20.0 and prof[z - 1] > 20.0:
            if abs(np.log(prof[z] / prof[z - 1])) > 0.08 and (z - steps[-1]) >= 8:
                steps.append(z)
    steps.append(nz)

    gains = np.ones(nz, dtype=np.float32)
    cum = 1.0
    for i in range(1, len(steps) - 1):
        cut = steps[i]
        lo_b = prof[max(steps[i - 1], cut - 5):cut]
        hi_b = prof[cut:min(steps[i + 1], cut + 5)]
        lo_v = float(np.median(lo_b[lo_b > 20.0])) if np.any(lo_b > 20.0) else 1.0
        hi_v = float(np.median(hi_b[hi_b > 20.0])) if np.any(hi_b > 20.0) else 1.0
        cum *= float(np.clip(lo_v / max(hi_v, 1e-3), 0.35, 3.0))
        gains[cut:steps[i + 1]] = cum
    gains = gaussian_filter1d(gains, sigma=1.3, mode="nearest")
    pos_g = gains[prof > 20.0]
    if pos_g.size > 0:
        gains /= float(np.median(pos_g))
    data *= gains[np.newaxis, np.newaxis, :]
    return nib.Nifti1Image(data, img.affine, img.header)


def build_multitissue_spine_torso_contrasts(
    base_01: np.ndarray,
    masks_dir: Path,
    shape: Tuple[int, int, int],
    grid_aff: np.ndarray,
    is_cervical: bool = False,
) -> Dict[str, np.ndarray]:
    """
    Build truly distinct, texture-preserving clinical T1 / T2 / PD / STIR volumes
    guided by real TotalSegmentator 3D organ/disc/cord/bone masks + real voxel micro-texture.
    """
    fg = compute_fg(base_01, thresh=0.032)
    base = base_01 * fg
    tex = local_micro_texture(base, sigma=2.6)

    # Start with realistic opposing generic soft-tissue & fat baselines derived from the real T1-like scan
    sig_present = sigmoid((base - 0.055) * 32.0) * fg
    # Subcutaneous/visceral adipose is consistently bright on T1w (base > 0.56)
    fat_est = sigmoid((base - 0.54) * 11.0) * sig_present
    muscle_est = sigmoid((base - 0.14) * 12.0) * sigmoid((0.46 - base) * 10.0) * sig_present

    # T1w baseline: bright fat, intermediate organs/muscle, dark air/fluid
    t1 = base.copy() * 0.92
    # T2w baseline: darker muscle/solid organs, moderately bright fat (no longer identical to T1!)
    t2 = (base * 0.42 + 0.16 * fat_est * tex + 0.05 * muscle_est * tex) * sig_present
    # PD baseline: balanced high-SNR soft-tissue weighting
    pd = (base * 0.62 + 0.18 * np.power(np.clip(base, 0.0, 1.0), 0.78)) * sig_present
    # STIR baseline: strongly suppress bright fat, moderate soft tissue
    stir = (base * 0.34 * (1.0 - 0.80 * fat_est) + 0.08 * muscle_est * tex) * sig_present

    # Load exact 3D masks
    vert = load_mask(masks_dir, "vertebrae", shape, grid_aff, blur=0.5)
    sacrum = load_mask(masks_dir, "sacrum", shape, grid_aff, blur=0.5)
    hips = np.clip(
        load_mask(masks_dir, "hip_left", shape, grid_aff, blur=0.5)
        + load_mask(masks_dir, "hip_right", shape, grid_aff, blur=0.5)
        + load_mask(masks_dir, "femur_left", shape, grid_aff, blur=0.5)
        + load_mask(masks_dir, "femur_right", shape, grid_aff, blur=0.5),
        0.0, 1.0,
    )
    discs = load_mask(masks_dir, "intervertebral_discs", shape, grid_aff, blur=0.45)
    cord = load_mask(masks_dir, "spinal_cord", shape, grid_aff, blur=0.45)
    brain = load_mask(masks_dir, "brain", shape, grid_aff, blur=0.6)
    lungs = np.clip(
        load_mask(masks_dir, "lung_left", shape, grid_aff, blur=0.8)
        + load_mask(masks_dir, "lung_right", shape, grid_aff, blur=0.8),
        0.0, 1.0,
    )
    liver = load_mask(masks_dir, "liver", shape, grid_aff, blur=0.65)
    spleen = load_mask(masks_dir, "spleen", shape, grid_aff, blur=0.65)
    k_l = load_mask(masks_dir, "kidney_left", shape, grid_aff, blur=0.6)
    k_r = load_mask(masks_dir, "kidney_right", shape, grid_aff, blur=0.6)
    kidneys = np.clip(k_l + k_r, 0.0, 1.0)
    gallbladder = load_mask(masks_dir, "gallbladder", shape, grid_aff, blur=0.55)
    bladder = load_mask(masks_dir, "urinary_bladder", shape, grid_aff, blur=0.6)
    stomach = load_mask(masks_dir, "stomach", shape, grid_aff, blur=0.6)
    bowel = np.clip(
        load_mask(masks_dir, "small_bowel", shape, grid_aff, blur=0.6)
        + load_mask(masks_dir, "colon", shape, grid_aff, blur=0.6)
        + load_mask(masks_dir, "duodenum", shape, grid_aff, blur=0.6),
        0.0, 1.0,
    )
    muscles = np.clip(
        load_mask(masks_dir, "autochthon_left", shape, grid_aff, blur=0.6)
        + load_mask(masks_dir, "autochthon_right", shape, grid_aff, blur=0.6)
        + load_mask(masks_dir, "iliopsoas_left", shape, grid_aff, blur=0.6)
        + load_mask(masks_dir, "iliopsoas_right", shape, grid_aff, blur=0.6)
        + load_mask(masks_dir, "gluteus_maximus_left", shape, grid_aff, blur=0.6)
        + load_mask(masks_dir, "gluteus_maximus_right", shape, grid_aff, blur=0.6)
        + load_mask(masks_dir, "gluteus_medius_left", shape, grid_aff, blur=0.6)
        + load_mask(masks_dir, "gluteus_medius_right", shape, grid_aff, blur=0.6),
        0.0, 1.0,
    )
    vessels = np.clip(
        load_mask(masks_dir, "aorta", shape, grid_aff, blur=0.5)
        + load_mask(masks_dir, "inferior_vena_cava", shape, grid_aff, blur=0.5),
        0.0, 1.0,
    )

    state = (t1, t2, pd, stir)

    # 1. Skeletal / Psoas / Paraspinal Muscles: intermediate T1, dark T2/STIR, medium PD
    if np.any(muscles > 0.1):
        state = blend_tissue(state, muscles, 0.39 * tex, 0.21 * tex, 0.45 * tex, 0.23 * tex, 0.85)

    # 2. Liver parenchyma: BRIGHTER on T1 (0.56), DARKER on T2/STIR (0.28 / 0.30)
    if np.any(liver > 0.1):
        state = blend_tissue(state, liver, 0.56 * tex, 0.28 * tex, 0.50 * tex, 0.29 * tex, 0.86)

    # 3. Spleen & Kidneys: DARKER on T1 (0.35), BRIGHTER on T2/STIR (0.67 / 0.72) -> Classic clinical inversion!
    if np.any(spleen > 0.1):
        state = blend_tissue(state, spleen, 0.35 * tex, 0.67 * tex, 0.57 * tex, 0.70 * tex, 0.88)
    if np.any(kidneys > 0.1):
        # Outer renal cortex + bright central collecting-system fluid on T2/STIR
        k_inner = gaussian_filter(binary_erosion(kidneys > 0.45, iterations=2).astype(np.float32), sigma=0.7)
        state = blend_tissue(state, kidneys, 0.37 * tex, 0.66 * tex, 0.58 * tex, 0.70 * tex, 0.88)
        if np.any(k_inner > 0.1):
            state = blend_tissue(state, k_inner, 0.20 * tex, 0.88 * tex, 0.68 * tex, 0.90 * tex, 0.78)

    # 4. Bowel / Stomach: keep gas pockets dark, make mucosal wall/fluid bright on T2/STIR
    if np.any(stomach > 0.1):
        st_fluid = stomach * sigmoid((base - 0.08) * 18.0)
        state = blend_tissue(state, st_fluid, 0.19 * tex, 0.86 * tex, 0.66 * tex, 0.88 * tex, 0.82)
    if np.any(bowel > 0.1):
        bw_sig = bowel * sigmoid((base - 0.12) * 16.0)
        state = blend_tissue(state, bw_sig, 0.31 * tex, 0.60 * tex, 0.52 * tex, 0.62 * tex, 0.65)

    # 5. Pure Fluid Organs (Gallbladder, Urinary Bladder): DARK T1, GLEAMING BRIGHT T2/STIR!
    if np.any(gallbladder > 0.1):
        state = blend_tissue(state, gallbladder, 0.16 * tex, 0.93 * tex, 0.70 * tex, 0.94 * tex, 0.92)
    if np.any(bladder > 0.1):
        state = blend_tissue(state, bladder, 0.15 * tex, 0.94 * tex, 0.71 * tex, 0.95 * tex, 0.94)

    # 6. Brain / Brainstem (for cervical): authentic gray-white neural tissue preserving micro-texture
    if is_cervical and np.any(brain > 0.1):
        # Brain CSF rim & sulci appear dark on T1 and bright on T2
        br_inner = gaussian_filter(binary_erosion(brain > 0.45, iterations=1).astype(np.float32), sigma=0.6)
        br_rim = np.clip(gaussian_filter(binary_dilation(brain > 0.35, iterations=1).astype(np.float32), sigma=0.7) - br_inner, 0.0, 1.0)
        state = blend_tissue(state, brain, 0.52 * tex, 0.46 * tex, 0.58 * tex, 0.48 * tex, 0.75)
        state = blend_tissue(state, br_rim, 0.18 * tex, 0.86 * tex, 0.66 * tex, 0.82 * tex, 0.78)

    # 7. Vertebral / Sacrum / Pelvic Marrow (bright T1, moderate T2, dark STIR) + dark cortical rim!
    bones = np.clip(vert + sacrum + hips, 0.0, 1.0)
    if np.any(bones > 0.1):
        b_bin = bones > 0.42
        b_inner = gaussian_filter(binary_erosion(b_bin, iterations=1).astype(np.float32), sigma=0.55)
        b_cortex = np.clip(gaussian_filter(b_bin.astype(np.float32), sigma=0.5) - b_inner, 0.0, 1.0)
        state = blend_tissue(state, b_inner, 0.68 * tex, 0.48 * tex, 0.62 * tex, 0.16 * tex, 0.86)
        state = blend_tissue(state, b_cortex, 0.11, 0.09, 0.10, 0.08, 0.82)

    # 8. Intervertebral Discs: dark outer annulus/endplate + bright hydrated nucleus on T2/STIR!
    if np.any(discs > 0.1):
        d_bin = discs > 0.38
        d_core = gaussian_filter(binary_erosion(d_bin, iterations=1).astype(np.float32), sigma=0.5)
        d_annulus = np.clip(gaussian_filter(d_bin.astype(np.float32), sigma=0.4) - d_core, 0.0, 1.0)
        state = blend_tissue(state, d_annulus, 0.18 * tex, 0.16 * tex, 0.22 * tex, 0.16 * tex, 0.86)
        state = blend_tissue(state, d_core, 0.29 * tex, 0.82 * tex, 0.64 * tex, 0.83 * tex, 0.90)

    # 9. Spinal Cord + Gleaming CSF Thecal Sac Halo!
    if np.any(cord > 0.1):
        c_bin = cord > 0.30
        c_dil = binary_dilation(c_bin, iterations=2)
        csf_sac = np.clip(
            gaussian_filter(c_dil.astype(np.float32), sigma=0.65)
            - gaussian_filter(c_bin.astype(np.float32), sigma=0.45),
            0.0, 1.0,
        )
        # Apply CSF sac first (dark on T1, gleaming white on T2/STIR!)
        state = blend_tissue(state, csf_sac, 0.14 * tex, 0.92 * tex, 0.68 * tex, 0.92 * tex, 0.90)
        # Crisp neural spinal cord right inside the bright CSF column!
        state = blend_tissue(state, cord, 0.46 * tex, 0.41 * tex, 0.54 * tex, 0.43 * tex, 0.90)

    # 10. Flowing Aorta & IVC Lumen -> realistic dark spin-echo flow void (eliminates s0175 white arterial bolus!)
    if np.any(vessels > 0.1):
        state = blend_tissue(state, vessels, 0.06, 0.05, 0.06, 0.05, 0.92)

    # 11. Lungs remain authentically air-dark across all contrasts
    if np.any(lungs > 0.1):
        lung_w = np.clip(lungs * 0.92, 0.0, 1.0)
        t1, t2, pd, stir = state
        t1 = t1 * (1.0 - lung_w) + 0.03 * lung_w
        t2 = t2 * (1.0 - lung_w) + 0.02 * lung_w
        pd = pd * (1.0 - lung_w) + 0.03 * lung_w
        stir = stir * (1.0 - lung_w) + 0.02 * lung_w
        state = (t1, t2, pd, stir)

    t1, t2, pd, stir = state
    return {
        "T1": np.clip(t1, 0.0, 1.0) * fg,
        "T2": np.clip(t2, 0.0, 1.0) * fg,
        "PD": np.clip(pd, 0.0, 1.0) * fg,
        "STIR": np.clip(stir, 0.0, 1.0) * fg,
    }


def process_cervical_v4() -> dict:
    print("\n=== PROCESS CERVICAL V4 (s0283 0.88x0.90x0.88 mm straight native axes!) ===", flush=True)
    img = nib.as_closest_canonical(nib.load(str(V4_DIR / "s0283_mri.nii.gz")))
    # Use s0283's own straight orthogonal voxel frame so there is ZERO diagonal tilt wedge and full 1.1mm sharpness!
    sp_in = np.linalg.norm(img.affine[:3, :3], axis=0)
    sh = img.shape
    raw_ext = np.array(sh, dtype=float) * sp_in
    print(f"  s0283 native shape={sh}, sp={np.round(sp_in,3)}, ext={np.round(raw_ext,1)} mm", flush=True)

    # Straightened canonical affine centered at origin (preserving exact voxel dimensions, zero tilt)
    ortho_aff = np.eye(4, dtype=np.float64)
    ortho_aff[0, 0] = sp_in[0]
    ortho_aff[1, 1] = sp_in[1]
    ortho_aff[2, 2] = sp_in[2]
    ortho_aff[:3, 3] = -0.5 * sp_in * (np.array(sh, dtype=float) - 1.0)
    img_straight = nib.Nifti1Image(img.get_fdata(dtype=np.float32), ortho_aff)

    # Also build straightened affine for s0283 masks using the exact same voxel-space coordinates
    w_min = ortho_aff[:3, 3].copy()
    w_max = w_min + sp_in * (np.array(sh, dtype=float) - 1.0)
    shape, sp, grid_aff = world_grid_rect(w_min, w_max, target_spacing=1.08, max_dims=(262, 178, 232))
    print(f"  target grid: {shape}, sp={sp:.3f} mm, ext={np.round(np.array(shape)*sp,1)}", flush=True)

    base_01 = norm_01(resample_to_grid(img_straight, shape, grid_aff))

    # Build a temporary straightened masks folder in-memory by passing ortho_aff-aligned loader
    src_masks_dir = V4_DIR / "s0283_masks"
    tmp_masks_dir = V4_DIR / "s0283_masks_straight"
    tmp_masks_dir.mkdir(parents=True, exist_ok=True)
    for mp in src_masks_dir.glob("*.nii.gz"):
        out_mp = tmp_masks_dir / mp.name
        if not out_mp.exists():
            mim = nib.as_closest_canonical(nib.load(str(mp)))
            nib.save(nib.Nifti1Image(mim.get_fdata(dtype=np.float32).astype(np.uint8), ortho_aff), str(out_mp))

    vols = build_multitissue_spine_torso_contrasts(
        base_01, tmp_masks_dir, shape, grid_aff, is_cervical=True
    )
    return finalize(
        region="cervical",
        label_txt="Cervical Spine",
        raw_vols=vols,
        sp=sp,
        contrasts=["T1", "T2", "PD", "STIR"],
        source_attribution="TotalSegmentator MRI v200 (s0283, 3.0T MAGNETOM Vida, 0.9mm native head-neck with exact discs, cord & vertebrae masks)",
        default_fov_read=220,
        default_fov_phase=240,
    )


def process_lumbar_v4() -> dict:
    print("\n=== PROCESS LUMBAR V4 (s0237 1.47x1.50x1.47 mm — full intact torso, NO aggressive erosion!) ===", flush=True)
    img = nib.as_closest_canonical(nib.load(str(V4_DIR / "s0237_mri.nii.gz")))
    aff, sh = img.affine, img.shape
    corners = np.array([[i * (sh[0] - 1), j * (sh[1] - 1), k * (sh[2] - 1), 1] for i in (0, 1) for j in (0, 1) for k in (0, 1)], dtype=float).T
    cw = aff @ corners
    w_min, w_max = cw[:3].min(axis=1), cw[:3].max(axis=1)
    # Trim very bottom below pelvis slightly so lumbar spine fills viewport crisply (T11..S1+pelvis)
    w_min[2] = max(w_min[2], cw[2].min() + 30.0)
    print(f"  raw bbox ext={np.round(w_max-w_min,1)} mm", flush=True)
    shape, sp, grid_aff = world_grid_rect(w_min, w_max, target_spacing=1.42, max_dims=(268, 158, 314))
    print(f"  target grid: {shape}, sp={sp:.3f} mm, ext={np.round(np.array(shape)*sp,1)}", flush=True)

    # s0237 has ZERO detached arms — preserve 100% of abdominal organs, muscles, discs, bone & fat!
    raw_01 = norm_01(resample_to_grid(img, shape, grid_aff), lo_p=0.5, hi_p=99.0)
    # s0237 is a dark-organ/fat-bright scan; gently lift mid-dark muscle/organs inside body contour before multi-tissue pass
    fg_raw = raw_01 > 0.025
    masks_dir = V4_DIR / "s0237_masks"
    for mn in ("liver", "spleen", "kidney_left", "kidney_right", "iliopsoas_left", "iliopsoas_right", "autochthon_left", "autochthon_right", "urinary_bladder", "vertebrae", "intervertebral_discs", "spinal_cord", "sacrum"):
        mm = load_mask(masks_dir, mn, shape, grid_aff, blur=0.0)
        fg_raw = fg_raw | (mm > 0.3)
    for z in range(fg_raw.shape[2]):
        fg_raw[:, :, z] = binary_fill_holes(fg_raw[:, :, z])
    fg_soft = np.clip(gaussian_filter(fg_raw.astype(np.float32), sigma=0.7) * 1.4, 0.0, 1.0)
    base_01 = np.power(np.clip(raw_01, 0.0, 1.0), 0.72) * fg_soft

    vols = build_multitissue_spine_torso_contrasts(
        base_01, masks_dir, shape, grid_aff, is_cervical=False
    )
    # Ensure full intact body foreground stays filled
    vols = {k: np.clip(v, 0.0, 1.0) * fg_soft for k, v in vols.items()}
    return finalize(
        region="lumbar",
        label_txt="Lumbar Spine",
        raw_vols=vols,
        sp=sp,
        contrasts=["T1", "T2", "PD", "STIR"],
        source_attribution="TotalSegmentator MRI v200 (s0237, 3.0T MAGNETOM Vida, 1.5mm abdomen-pelvis with razor-sharp T12-L5-S1, discs, cord & sacrum)",
        default_fov_read=260,
        default_fov_phase=300,
    )


def mask_z_bounds(masks_dir: Path, name: str) -> Optional[Tuple[float, float]]:
    p = masks_dir / f"{name}.nii.gz"
    if not p.exists():
        return None
    im = nib.as_closest_canonical(nib.load(str(p)))
    arr = im.get_fdata()
    zs = np.where(arr.max(axis=(0, 1)) > 0.5)[0]
    if zs.size == 0:
        return None
    return float(zs[0] * im.affine[2, 2] + im.affine[2, 3]), float(zs[-1] * im.affine[2, 2] + im.affine[2, 3])


def process_thoracic_v4(eq_img: nib.Nifti1Image) -> dict:
    print("\n=== PROCESS THORACIC V4 (s0175 Z-eq, torso-isolated, dark flow-void, multi-tissue contrasts) ===", flush=True)
    masks_dir = V3_DIR / "s0175_masks"
    aff, sh = eq_img.affine, eq_img.shape
    corners = np.array([[i * (sh[0] - 1), j * (sh[1] - 1), k * (sh[2] - 1), 1] for i in (0, 1) for j in (0, 1) for k in (0, 1)], dtype=float).T
    cw = aff @ corners
    w_min = np.array([-182.0, cw[1].min(), 0.0], dtype=float)
    w_max = np.array([182.0, cw[1].max(), 0.0], dtype=float)
    ll = mask_z_bounds(masks_dir, "lung_left")
    w_min[2], w_max[2] = (ll[0] - 18.0, ll[1] + 45.0) if ll else (-400.0, -35.0)
    shape, sp, grid_aff = world_grid_rect(w_min, w_max, target_spacing=1.60, max_dims=(228, 185, 232))
    print(f"  target grid: {shape}, sp={sp:.3f} mm, ext={np.round(np.array(shape)*sp,1)}", flush=True)
    base_01 = isolate_torso(norm_01(resample_to_grid(eq_img, shape, grid_aff)), sp, max_half_x_mm=170.0, keep_shoulders=True)
    vols = build_multitissue_spine_torso_contrasts(base_01, masks_dir, shape, grid_aff, is_cervical=False)
    return finalize(
        region="thoracic",
        label_txt="Thoracic Spine",
        raw_vols=vols,
        sp=sp,
        contrasts=["T1", "T2", "PD", "STIR"],
        source_attribution="TotalSegmentator MRI v200 (s0175, Zenodo 14710732, Z-equalized thoracic spine, lungs, discs, cord & dark flow-void vessels)",
        default_fov_read=260,
        default_fov_phase=320,
    )


def process_abdomen_v4(eq_img: nib.Nifti1Image) -> dict:
    print("\n=== PROCESS ABDOMEN V4 (s0175 mid-lungs..pelvis, torso-isolated, dark flow-void, multi-tissue contrasts) ===", flush=True)
    masks_dir = V3_DIR / "s0175_masks"
    aff, sh = eq_img.affine, eq_img.shape
    corners = np.array([[i * (sh[0] - 1), j * (sh[1] - 1), k * (sh[2] - 1), 1] for i in (0, 1) for j in (0, 1) for k in (0, 1)], dtype=float).T
    cw = aff @ corners
    w_min = np.array([-185.0, cw[1].min(), cw[2].min()], dtype=float)
    w_max = np.array([185.0, cw[1].max(), cw[2].max()], dtype=float)
    ll = mask_z_bounds(masks_dir, "lung_left")
    bl = mask_z_bounds(masks_dir, "urinary_bladder")
    if ll:
        z_lung_mid = 0.40 * ll[0] + 0.60 * ll[1]
        w_max[2] = min(w_max[2], max(z_lung_mid + 35.0, ll[1] + 15.0))
    if bl:
        w_min[2] = max(w_min[2], bl[0] - 65.0)
    shape, sp, grid_aff = world_grid_rect(w_min, w_max, target_spacing=2.0, max_dims=(200, 160, 316))
    print(f"  target grid: {shape}, sp={sp:.3f} mm, ext={np.round(np.array(shape)*sp,1)}", flush=True)
    base_01 = isolate_torso(norm_01(resample_to_grid(eq_img, shape, grid_aff)), sp, max_half_x_mm=176.0, keep_shoulders=True)
    vols = build_multitissue_spine_torso_contrasts(base_01, masks_dir, shape, grid_aff, is_cervical=False)
    return finalize(
        region="abdomen",
        label_txt="Abdomen & Pelvis",
        raw_vols=vols,
        sp=sp,
        contrasts=["T1", "T2", "PD", "STIR"],
        source_attribution="TotalSegmentator MRI v200 (s0175, Zenodo 14710732, Mid-Lungs through Full Pelvis with multi-tissue T1/T2/PD/STIR)",
        default_fov_read=380,
        default_fov_phase=380,
    )


def process_knee_v4_contrast() -> dict:
    """Sharpen T1 vs T2 vs PD vs STIR contrast directly on our already-verified living-human 3D knee."""
    print("\n=== PROCESS KNEE V4 CONTRAST (sharpen T1/T2/PD/STIR separation) ===", flush=True)
    kdir = OUT_DIR / "knee"
    t1_im = nib.load(str(kdir / "t1.nii.gz"))
    pd_im = nib.load(str(kdir / "pd.nii.gz"))
    stir_im = nib.load(str(kdir / "stir.nii.gz"))
    sp = float(abs(pd_im.affine[0, 0]))
    pd_01 = np.clip(pd_im.get_fdata(dtype=np.float32) / 4095.0, 0.0, 1.0)
    fs_01 = np.clip(stir_im.get_fdata(dtype=np.float32) / 4095.0, 0.0, 1.0)
    t1_old = np.clip(t1_im.get_fdata(dtype=np.float32) / 4095.0, 0.0, 1.0)
    fg = compute_fg(np.maximum(pd_01, fs_01), thresh=0.03)
    tex = local_micro_texture(np.maximum(pd_01, fs_01 * 0.7), sigma=2.8)

    # Identify joint effusion / fluid (bright on FS, lower on non-FS T1) and marrow/fat (bright on PD/T1, dark on FS)
    fluid = sigmoid((fs_01 - 0.56) * 11.0) * sigmoid((fs_01 - t1_old - 0.14) * 9.0) * fg
    fat_marrow = sigmoid((pd_01 - 0.48) * 10.0) * sigmoid((pd_01 - fs_01 - 0.16) * 8.0) * fg
    muscle = sigmoid((pd_01 - 0.14) * 12.0) * sigmoid((0.46 - pd_01) * 9.0) * (1.0 - fluid) * (1.0 - fat_marrow) * fg

    t1 = np.clip((pd_01 * 0.88 + 0.18 * fat_marrow * tex) * (1.0 - 0.82 * fluid) * (1.0 - 0.10 * muscle), 0.0, 1.0) * fg
    t2 = np.clip((pd_01 * 0.46 + 0.16 * fat_marrow * tex + 0.94 * fluid * tex) * (1.0 - 0.35 * muscle), 0.0, 1.0) * fg
    pd = np.clip(pd_01 * 0.95 + 0.08 * fat_marrow * tex, 0.0, 1.0) * fg
    stir = np.clip(fs_01 * 0.98 * (1.0 - 0.45 * fat_marrow) + 0.25 * fluid * tex, 0.0, 1.0) * fg

    return finalize(
        region="knee",
        label_txt="Knee (Full 3D)",
        raw_vols={"T1": t1, "T2": t2, "PD": pd, "STIR": stir},
        sp=sp,
        contrasts=["T1", "T2", "PD", "STIR"],
        source_attribution="micheal22/knee-mri-demo-data (in-vivo clinical knee, fused SAG PD + AX PD FS + COR PD FS + SAG T2 FS, 178mm S-I)",
        default_fov_read=180,
        default_fov_phase=180,
    )


def main():
    only = set(sys.argv[1:])
    if not only or "cervical" in only:
        process_cervical_v4()
    if not only or "lumbar" in only:
        process_lumbar_v4()

    if not only or "thoracic" in only or "abdomen" in only:
        s0175_raw = nib.as_closest_canonical(nib.load(str(CACHE_DIR / "abdomen_v2" / "s0175_mri.nii.gz")))
        s0175_eq = equalize_s0175_z_stations(s0175_raw)
        if not only or "thoracic" in only:
            process_thoracic_v4(s0175_eq)
        if not only or "abdomen" in only:
            process_abdomen_v4(s0175_eq)
    if not only or "knee" in only:
        process_knee_v4_contrast()

    # Rebuild public/volumes/index.json
    index = {}
    for r in ("brain", "cervical", "thoracic", "lumbar", "knee", "abdomen"):
        mp = OUT_DIR / r / "manifest.json"
        if mp.exists():
            index[r] = json.loads(mp.read_text())
    (OUT_DIR / "index.json").write_text(json.dumps(index, indent=2))
    print(f"\n[done] Updated {OUT_DIR / 'index.json'} ({len(index)} volumes)", flush=True)


if __name__ == "__main__":
    main()
