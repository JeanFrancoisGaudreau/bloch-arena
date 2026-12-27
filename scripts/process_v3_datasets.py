#!/usr/bin/env python3
"""
process_v3_datasets.py
Standardizes upgraded real clinical 3D MRI volumes for:
  - cervical  (TotalSegmentator MRI v200 s0460: brain/cerebellum, C1-T3, clavicles, shoulders, lung apices)
  - thoracic  (TotalSegmentator MRI v200 s0175: Z-gain equalized, torso-isolated, C7-L1/L2 with cord/vertebrae/lung masks)
  - lumbar    (TotalSegmentator MRI v200 s0175: Z-gain equalized, torso-isolated, T10/diaphragm-liver-kidneys-psoas-L1-L5-sacrum)
Keeps brain and abdomen intact.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Dict, List, Tuple

import nibabel as nib
import numpy as np
from PIL import Image, ImageDraw, ImageFont
from scipy.ndimage import (
    affine_transform,
    binary_closing,
    binary_dilation,
    binary_fill_holes,
    binary_opening,
    gaussian_filter,
    gaussian_filter1d,
    label,
)

ROOT_DIR = Path(__file__).resolve().parent.parent
CACHE_DIR = Path(__file__).resolve().parent / ".cache"
V3_DIR = CACHE_DIR / "v3"
MASKS_DIR = V3_DIR / "s0175_masks"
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


def scale_to_i16(arr: np.ndarray, fixed_01: bool = False) -> Tuple[np.ndarray, int, int]:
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
        for col, (pn, sl) in enumerate([("Mid-Sag", sag), ("Mid-Cor", cor), ("Mid-Ax", axi)]):
            x0 = pad + col * (cw + pad)
            y0 = pad + r * (ch + hh + pad)
            draw.text((x0 + 4, y0 + 6), f"{region.upper()} | {c} | {pn} ({round(vol.shape[0]*sp)}x{round(vol.shape[1]*sp)}x{round(vol.shape[2]*sp)}mm)", fill=(245, 190, 80), font=font)
            canvas.paste(mk(sl), (x0, y0 + hh))
    out = PREVIEW_DIR / f"{region}_verify.png"
    canvas.save(out)
    print(f"  [preview] {out}")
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
        vi16, w, l = scale_to_i16(raw_vols[c], fixed_01=(c == "STIR"))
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


def equalize_s0175_z_stations(img: nib.Nifti1Image) -> nib.Nifti1Image:
    """
    Detect discrete whole-body multi-station Z gain steps in s0175 using posterior
    paraspinal tissue (excluding anterior lungs & high-flow aorta) and equalize
    smoothly so zero horizontal station seams remain.
    """
    data = np.nan_to_num(img.get_fdata(dtype=np.float32), nan=0.0).copy()
    nx, ny, nz = data.shape
    cx, cy = nx // 2, ny // 2
    sx_half = max(10, int(round(85.0 / abs(img.affine[0, 0]))))
    sy_half = max(10, int(round(90.0 / abs(img.affine[1, 1]))))
    x0, x1 = max(0, cx - sx_half), min(nx, cx + sx_half)
    y0, y1 = max(0, cy - sy_half), max(1, cy - int(round(0.12 * sy_half)))

    # Gently compress extreme arterial-inflow spikes above 99.3rd percentile per slice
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

    # Detect sharp discrete step boundaries where |log(p[z]/p[z-1])| > 0.08
    steps = [0]
    for z in range(1, nz):
        if prof[z] > 20.0 and prof[z - 1] > 20.0:
            ratio = prof[z] / prof[z - 1]
            if abs(np.log(ratio)) > 0.08 and (z - steps[-1]) >= 8:
                steps.append(z)
    steps.append(nz)
    print(f"  [z-eq] detected posterior-tissue station cuts at z indices: {steps}")

    gains = np.ones(nz, dtype=np.float32)
    cum_gain = 1.0
    for i in range(1, len(steps) - 1):
        cut = steps[i]
        lo_band = prof[max(steps[i - 1], cut - 5):cut]
        hi_band = prof[cut:min(steps[i + 1], cut + 5)]
        lo_v = float(np.median(lo_band[lo_band > 20.0])) if np.any(lo_band > 20.0) else 1.0
        hi_v = float(np.median(hi_band[hi_band > 20.0])) if np.any(hi_band > 20.0) else 1.0
        step_ratio = np.clip(lo_v / max(hi_v, 1e-3), 0.35, 3.0)
        cum_gain *= step_ratio
        gains[cut:steps[i + 1]] = cum_gain
        print(f"    cut z={cut}: lo={lo_v:.1f} -> hi={hi_v:.1f}, factor={step_ratio:.3f}, cum={cum_gain:.3f}")

    gains = gaussian_filter1d(gains, sigma=1.3, mode="nearest")
    pos_g = gains[prof > 20.0]
    if pos_g.size > 0:
        gains /= float(np.median(pos_g))

    data *= gains[np.newaxis, np.newaxis, :]
    return nib.Nifti1Image(data, img.affine, img.header)


def isolate_torso_keep_arms_out(
    vol: np.ndarray,
    sp: float,
    is_lumbar: bool = True,
    max_half_x_mm: float = 172.0,
) -> np.ndarray:
    """Per-axial-slice 2D largest-component torso isolation removing detached arms/forearms cleanly."""
    nx, ny, nz = vol.shape
    cx = (nx - 1) * 0.5
    xs = (np.arange(nx, dtype=np.float32) - cx) * sp
    x_mask = np.abs(xs) <= max_half_x_mm
    x_mask_shoulder = np.abs(xs) <= 168.0
    trimmed = vol.copy()
    trimmed[~x_mask, :, :] = 0.0

    nz_vals = trimmed[trimmed > 1e-3]
    thr = float(np.percentile(nz_vals, 10)) if nz_vals.size > 100 else 0.06
    level_thr = max(0.09, thr * 1.15)

    keep = np.zeros((nx, ny, nz), dtype=bool)
    shoulder_z = int(nz * 0.72)
    for z in range(nz):
        sl = trimmed[:, :, z]
        bw2d = sl > level_thr
        if not np.any(bw2d):
            continue
        if is_lumbar or z < shoulder_z:
            # Break armpit/side-gap bridges, then keep ONLY the single central torso oval
            opened = binary_opening(bw2d, iterations=3)
            src_cc = opened if np.any(opened) else bw2d
            lbl, num = label(src_cc)
            if num > 1:
                counts = np.bincount(lbl.ravel())
                counts[0] = 0
                main_lbl = int(np.argmax(counts))
                comp = lbl == main_lbl
            else:
                comp = src_cc
            comp = binary_fill_holes(comp)
            comp = binary_dilation(comp, iterations=3)
            keep[:, :, z] = comp
        else:
            comp = bw2d.copy()
            comp[~x_mask_shoulder, :] = False
            comp = binary_fill_holes(comp)
            comp = binary_dilation(comp, iterations=2)
            keep[:, :, z] = comp

    soft = np.clip(gaussian_filter(keep.astype(np.float32), sigma=0.7) * 1.35, 0.0, 1.0)
    return trimmed * soft


def mask_world_z_bounds(mask_name: str) -> Tuple[float, float] | None:
    p = MASKS_DIR / mask_name
    if not p.exists():
        return None
    im = nib.as_closest_canonical(nib.load(str(p)))
    arr = im.get_fdata()
    zs = np.where(arr.max(axis=(0, 1)) > 0.5)[0]
    if zs.size == 0:
        return None
    return float(zs[0] * im.affine[2, 2] + im.affine[2, 3]), float(zs[-1] * im.affine[2, 2] + im.affine[2, 3])


def load_mask_on_grid(mask_name: str, shape: Tuple[int, int, int], grid_aff: np.ndarray, blur_sigma: float = 0.8) -> np.ndarray:
    p = MASKS_DIR / mask_name
    if not p.exists():
        return np.zeros(shape, dtype=np.float32)
    im = nib.as_closest_canonical(nib.load(str(p)))
    m = resample_to_grid(im, shape, grid_aff, order=1)
    m = np.clip(m, 0.0, 1.0)
    if blur_sigma > 0:
        m = gaussian_filter(m, sigma=blur_sigma)
    return np.clip(m, 0.0, 1.0).astype(np.float32)


def process_cervical() -> dict:
    print("\n=== PROCESS CERVICAL (TotalSegmentator MRI v200 s0460 Head-Neck) ===")
    img = nib.as_closest_canonical(nib.load(str(V3_DIR / "s0460_mri.nii.gz")))
    aff = img.affine
    sh = img.shape
    corners = np.array([[i * (sh[0] - 1), j * (sh[1] - 1), k * (sh[2] - 1), 1] for i in (0, 1) for j in (0, 1) for k in (0, 1)], dtype=float).T
    cw = aff @ corners
    w_min = cw[:3].min(axis=1)
    w_max = cw[:3].max(axis=1)
    print(f"  s0460 world bbox: min={np.round(w_min,1)}, max={np.round(w_max,1)}, ext={np.round(w_max-w_min,1)}")

    shape, sp, grid_aff = world_grid_rect(w_min, w_max, target_spacing=1.10, max_dims=(256, 200, 256))
    print(f"  target grid: {shape}, sp={sp:.2f} mm, ext={np.round(np.array(shape)*sp,1)}")

    t1 = norm_01(resample_to_grid(img, shape, grid_aff))
    fg = compute_fg(t1, thresh=0.04)
    t1 *= fg

    # Clean monotonic texture-preserving curves (no broad csf_proxy washout or perimeter halo)
    sig = sigmoid((t1 - 0.07) * 30.0) * fg
    fat_prob = sigmoid((t1 - 0.54) * 11.0) * sig
    very_bright = sigmoid((t1 - 0.74) * 12.0) * sig
    mid_tissue = sigmoid((t1 - 0.16) * 14.0) * sigmoid((0.52 - t1) * 10.0) * sig

    t2 = norm_01((0.82 * np.power(t1, 1.08) + 0.32 * very_bright + 0.12 * fat_prob) * sig) * fg
    pd = norm_01((0.62 * t1 + 0.42 * t2) * sig) * fg
    # Natural STIR: attenuate bright fat while keeping soft tissue mid-gray (do NOT over-stretch via norm_01!)
    stir = np.clip((0.85 * np.power(t1, 1.15) * (1.0 - 0.72 * fat_prob) + 0.38 * very_bright) * sig, 0.0, 1.0) * fg

    return finalize(
        region="cervical",
        label_txt="Cervical Spine",
        raw_vols={"T1": t1, "T2": t2, "PD": pd, "STIR": stir},
        sp=sp,
        contrasts=["T1", "T2", "PD", "STIR"],
        source_attribution="TotalSegmentator MRI v200 Head-Neck 3D (s0460, Zenodo 14710732, lower brain through upper lungs & shoulders)",
        default_fov_read=220,
        default_fov_phase=240,
    )


def build_torso_contrasts(
    t1_raw: np.ndarray,
    sp: float,
    shape: Tuple[int, int, int],
    grid_aff: np.ndarray,
    is_lumbar: bool,
) -> Dict[str, np.ndarray]:
    t1 = norm_01(t1_raw)
    t1 = isolate_torso_keep_arms_out(t1, sp, is_lumbar=is_lumbar, max_half_x_mm=172.0)
    fg = compute_fg(t1, thresh=0.03)
    t1 *= fg

    # Load anatomical masks with gentle texture-preserving weights (NO flat-white blowout!)
    lung_l = load_mask_on_grid("lung_left.nii.gz", shape, grid_aff, blur_sigma=1.0)
    lung_r = load_mask_on_grid("lung_right.nii.gz", shape, grid_aff, blur_sigma=1.0)
    lungs = np.clip(lung_l + lung_r, 0.0, 1.0)
    cord = load_mask_on_grid("spinal_cord.nii.gz", shape, grid_aff, blur_sigma=0.7)
    cord_dil = np.clip(gaussian_filter(binary_dilation(cord > 0.25, iterations=1).astype(np.float32), sigma=0.7), 0.0, 1.0)
    csf_halo = np.clip(cord_dil - cord * 0.55, 0.0, 1.0)

    k_l = load_mask_on_grid("kidney_left.nii.gz", shape, grid_aff, blur_sigma=0.8)
    k_r = load_mask_on_grid("kidney_right.nii.gz", shape, grid_aff, blur_sigma=0.8)
    kidneys = np.clip(k_l + k_r, 0.0, 1.0)
    liver = load_mask_on_grid("liver.nii.gz", shape, grid_aff, blur_sigma=0.8)
    spleen = load_mask_on_grid("spleen.nii.gz", shape, grid_aff, blur_sigma=0.8)

    sig_present = sigmoid((t1 - 0.07) * 28.0) * fg * (1.0 - 0.88 * lungs)
    fat_prob = sigmoid((t1 - 0.48) * 11.0) * sig_present
    mid_soft = sigmoid((t1 - 0.14) * 12.0) * sigmoid((0.46 - t1) * 10.0) * sig_present
    bright_fluid = sigmoid((t1 - 0.68) * 12.0) * sig_present

    # T1w: preserve authentic s0175 anatomy (bright fat, intermediate organs, dark CSF/lungs/air)
    t1_out = np.clip(t1 * (1.0 - 0.18 * csf_halo), 0.0, 1.0) * fg

    # Texture-modulated organ highlights keep internal parenchyma sharp
    tex_mod = 0.35 + 0.65 * t1
    t2_raw = (
        np.power(np.clip(t1, 0.0, 1.0), 1.08) * 0.86
        + 0.24 * bright_fluid
        + 0.14 * fat_prob
        + 0.20 * csf_halo * (0.45 + 0.55 * t1)
        + 0.14 * kidneys * tex_mod
        + 0.12 * spleen * tex_mod
        - 0.07 * liver * tex_mod
    ) * np.clip(sig_present + csf_halo * 0.6, 0.0, 1.0)
    t2_out = norm_01(t2_raw) * fg

    pd_out = norm_01((0.60 * t1_out + 0.44 * t2_out) * fg) * fg

    # Natural STIR: attenuate fat without flattening soft tissue or blowing out organs via re-stretch
    stir_raw = (
        (0.84 * np.power(np.clip(t1, 0.0, 1.0), 1.12) * (1.0 - 0.72 * fat_prob * (1.0 - 0.7 * csf_halo))
        + 0.32 * bright_fluid)
        + 0.24 * csf_halo * (0.50 + 0.50 * t1)
        + 0.14 * kidneys * tex_mod
        + 0.12 * spleen * tex_mod
    ) * np.clip(sig_present + csf_halo * 0.6, 0.0, 1.0)
    stir_out = np.clip(stir_raw, 0.0, 1.0) * fg

    return {"T1": t1_out, "T2": t2_out, "PD": pd_out, "STIR": stir_out}


def process_thoracic(eq_img: nib.Nifti1Image) -> dict:
    print("\n=== PROCESS THORACIC (s0175 Z-eq, torso-isolated, C7..L1/L2) ===")
    aff = eq_img.affine
    sh = eq_img.shape
    w_min = np.array([-185.0, aff[1, 3], 0.0], dtype=float)
    w_max = np.array([185.0, aff[1, 3] + (sh[1] - 1) * aff[1, 1], 0.0], dtype=float)

    # Full torso A-P extent
    corners = np.array([[i * (sh[0] - 1), j * (sh[1] - 1), k * (sh[2] - 1), 1] for i in (0, 1) for j in (0, 1) for k in (0, 1)], dtype=float).T
    cw = aff @ corners
    w_min[1], w_max[1] = cw[1].min(), cw[1].max()

    # Exact anatomical crop using lung masks (~C7 above apices to ~L1/L2 below lung bases)
    ll = mask_world_z_bounds("lung_left.nii.gz")
    if ll:
        z_bot = ll[0] - 18.0
        z_top = ll[1] + 45.0
    else:
        z_bot, z_top = -400.0, -35.0
    w_min[2], w_max[2] = z_bot, z_top
    print(f"  crop world Z: [{w_min[2]:.1f}, {w_max[2]:.1f}] (height={w_max[2]-w_min[2]:.1f} mm)")

    shape, sp, grid_aff = world_grid_rect(w_min, w_max, target_spacing=1.55, max_dims=(230, 185, 240))
    print(f"  target grid: {shape}, sp={sp:.2f} mm, ext={np.round(np.array(shape)*sp,1)}")

    t1_raw = resample_to_grid(eq_img, shape, grid_aff)
    vols = build_torso_contrasts(t1_raw, sp, shape, grid_aff, is_lumbar=False)

    return finalize(
        region="thoracic",
        label_txt="Thoracic Spine",
        raw_vols=vols,
        sp=sp,
        contrasts=["T1", "T2", "PD", "STIR"],
        source_attribution="TotalSegmentator MRI v200 (s0175, Zenodo 14710732, Z-equalized thoracic spine, lungs, ribs & cord)",
        default_fov_read=260,
        default_fov_phase=320,
    )


def process_lumbar(eq_img: nib.Nifti1Image) -> dict:
    print("\n=== PROCESS LUMBAR (s0175 Z-eq, torso-isolated, T10/diaphragm..Sacrum) ===")
    aff = eq_img.affine
    sh = eq_img.shape
    w_min = np.array([-185.0, 0.0, 0.0], dtype=float)
    w_max = np.array([185.0, 0.0, 0.0], dtype=float)

    corners = np.array([[i * (sh[0] - 1), j * (sh[1] - 1), k * (sh[2] - 1), 1] for i in (0, 1) for j in (0, 1) for k in (0, 1)], dtype=float).T
    cw = aff @ corners
    w_min[1], w_max[1] = cw[1].min(), cw[1].max()

    # Exact anatomical crop matching Image 2 (lower liver/diaphragm/T10/both kidneys -> L1-L5 -> full sacrum)
    kl = mask_world_z_bounds("kidney_left.nii.gz")
    kr = mask_world_z_bounds("kidney_right.nii.gz")
    sac = mask_world_z_bounds("sacrum.nii.gz")
    z_top = max(kl[1] if kl else -380.0, kr[1] if kr else -380.0) + 90.0
    z_bot = (sac[0] if sac else -611.0) - 25.0
    w_min[2], w_max[2] = z_bot, z_top
    print(f"  crop world Z: [{w_min[2]:.1f}, {w_max[2]:.1f}] (height={w_max[2]-w_min[2]:.1f} mm)")

    shape, sp, grid_aff = world_grid_rect(w_min, w_max, target_spacing=1.55, max_dims=(232, 188, 240))
    print(f"  target grid: {shape}, sp={sp:.2f} mm, ext={np.round(np.array(shape)*sp,1)}")

    t1_raw = resample_to_grid(eq_img, shape, grid_aff)
    vols = build_torso_contrasts(t1_raw, sp, shape, grid_aff, is_lumbar=True)

    return finalize(
        region="lumbar",
        label_txt="Lumbar Spine",
        raw_vols=vols,
        sp=sp,
        contrasts=["T1", "T2", "PD", "STIR"],
        source_attribution="TotalSegmentator MRI v200 (s0175, Zenodo 14710732, Z-equalized lumbar spine, kidneys, liver, psoas & sacrum)",
        default_fov_read=260,
        default_fov_phase=300,
    )


def main():
    process_cervical()

    s0175_raw = nib.as_closest_canonical(nib.load(str(CACHE_DIR / "abdomen_v2" / "s0175_mri.nii.gz")))
    s0175_eq = equalize_s0175_z_stations(s0175_raw)
    process_thoracic(s0175_eq)
    process_lumbar(s0175_eq)

    # Update index.json with all 6 volume directories
    index = {}
    for r in ("brain", "cervical", "thoracic", "lumbar", "knee", "abdomen"):
        mp = OUT_DIR / r / "manifest.json"
        if mp.exists():
            index[r] = json.loads(mp.read_text())
    (OUT_DIR / "index.json").write_text(json.dumps(index, indent=2))
    print(f"\n[done] Updated {OUT_DIR / 'index.json'} ({len(index)} volumes)")


if __name__ == "__main__":
    main()
