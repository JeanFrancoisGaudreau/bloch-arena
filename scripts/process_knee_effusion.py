#!/usr/bin/env python3
"""
process_knee_effusion.py
Builds a tall (~178 mm S-I), 100% intact living-human 3D Knee volume by fusing
the 4 co-registered orthogonal clinical DICOM series from micheal22/knee-mri-demo-data
(sample_data/effusion): SAG PD (1024x1024), AX PD FS, COR PD FS, and SAG T2 FS.
"""

from __future__ import annotations

import json
import shutil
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
    binary_fill_holes,
    gaussian_filter,
)

ROOT_DIR = Path(__file__).resolve().parent.parent
EFF_DIR = Path(__file__).resolve().parent / ".cache" / "v3" / "knee_effusion"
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


def load_dicom_series(series_dir: Path) -> Tuple[str, np.ndarray, np.ndarray, np.ndarray, Tuple[float, float, float]]:
    """
    Returns (desc, data[cols, rows, nz], ras_affine, center_ras, spacing[dx, dy, dz]).
    Strictly sorts slices along normal = cross(row_dir, col_dir) and converts LPS -> RAS.
    """
    dcms = [pydicom.dcmread(str(p)) for p in sorted(series_dir.glob("*.dcm"))]
    desc = str(getattr(dcms[0], "SeriesDescription", series_dir.name)).strip().upper()
    iop = [float(x) for x in dcms[0].ImageOrientationPatient]
    row_dir = np.array(iop[:3], dtype=np.float64)
    col_dir = np.array(iop[3:], dtype=np.float64)
    row_dir /= np.linalg.norm(row_dir)
    col_dir /= np.linalg.norm(col_dir)
    normal = np.cross(row_dir, col_dir)
    normal /= np.linalg.norm(normal)

    s_list = []
    for ds in dcms:
        ipp = np.array([float(x) for x in ds.ImagePositionPatient], dtype=np.float64)
        s_list.append((float(np.dot(ipp, normal)), ipp, ds))
    s_list.sort(key=lambda t: t[0])

    diffs = [s_list[i + 1][0] - s_list[i][0] for i in range(len(s_list) - 1)]
    dz = float(np.median([d for d in diffs if d > 1e-4])) if diffs else float(getattr(s_list[0][2], "SliceThickness", 3.0))
    ps = [float(x) for x in s_list[0][2].PixelSpacing]
    dx, dy = ps[1], ps[0]
    rows, cols = int(s_list[0][2].Rows), int(s_list[0][2].Columns)
    nz = len(s_list)

    # Downsample 1024x1024 in-plane by 2x to match ~0.33mm cleanly and speed up 3D resampling
    stride = 2 if cols >= 900 else 1
    out_c = cols // stride
    out_r = rows // stride
    eff_dx = dx * stride
    eff_dy = dy * stride

    vol = np.zeros((out_c, out_r, nz), dtype=np.float32)
    for k, (_pos, _ipp, ds) in enumerate(s_list):
        arr = ds.pixel_array.astype(np.float32)
        arr = arr * float(getattr(ds, "RescaleSlope", 1.0)) + float(getattr(ds, "RescaleIntercept", 0.0))
        if stride == 2:
            arr = 0.25 * (
                arr[0:out_r * 2:2, 0:out_c * 2:2]
                + arr[1:out_r * 2:2, 0:out_c * 2:2]
                + arr[0:out_r * 2:2, 1:out_c * 2:2]
                + arr[1:out_r * 2:2, 1:out_c * 2:2]
            )
        vol[:, :, k] = arr.T

    # Build LPS affine mapping (i=col, j=row, k=slice) -> LPS mm
    lps_aff = np.eye(4, dtype=np.float64)
    lps_aff[:3, 0] = row_dir * eff_dx
    lps_aff[:3, 1] = col_dir * eff_dy
    lps_aff[:3, 2] = normal * dz
    lps_aff[:3, 3] = s_list[0][1]

    # Convert LPS -> RAS
    lps_to_ras = np.diag([-1.0, -1.0, 1.0, 1.0])
    ras_aff = lps_to_ras @ lps_aff
    center_vox = np.array([(out_c - 1) * 0.5, (out_r - 1) * 0.5, (nz - 1) * 0.5, 1.0], dtype=np.float64)
    center_ras = (ras_aff @ center_vox)[:3]

    fov_mm = [out_c * eff_dx, out_r * eff_dy, nz * dz]
    print(f"  [load] {desc:10s} shape=({out_c},{out_r},{nz}) sp=({eff_dx:.3f},{eff_dy:.3f},{dz:.3f}) fov_mm={[round(x,1) for x in fov_mm]} center={np.round(center_ras,1).tolist()}")
    return desc, vol, ras_aff, center_ras, (eff_dx, eff_dy, dz)


def resample_with_slab_weight(
    vol: np.ndarray,
    src_aff: np.ndarray,
    out_shape: Tuple[int, int, int],
    out_aff: np.ndarray,
    taper_mm: float = 8.0,
) -> Tuple[np.ndarray, np.ndarray]:
    """Resample intensity AND a smooth cosine-tapered 3D slab-validity weight mask onto out_aff."""
    # Pre-smooth gently along high-res axes to avoid aliasing when resampling to ~0.95mm isotropic
    sp_in = np.linalg.norm(src_aff[:3, :3], axis=0)
    sp_out = float(np.linalg.norm(out_aff[:3, 0]))
    sigmas = [max(0.0, 0.45 * (sp_out / max(s, 1e-3))) if s < sp_out * 0.85 else 0.0 for s in sp_in]
    vol_s = gaussian_filter(vol, sigma=sigmas) if any(s > 0.1 for s in sigmas) else vol

    # Construct 3D separable cosine-tapered weight inside the source volume box
    def axis_taper(n: int, sp: float) -> np.ndarray:
        t = np.ones(n, dtype=np.float32)
        dist_mm = np.minimum(np.arange(n, dtype=np.float32), np.arange(n - 1, -1, -1, dtype=np.float32)) * sp
        edge = dist_mm < taper_mm
        t[edge] = 0.5 * (1.0 - np.cos(np.pi * dist_mm[edge] / max(taper_mm, 1e-3)))
        return np.clip(t, 0.0, 1.0)

    wx = axis_taper(vol.shape[0], sp_in[0])
    wy = axis_taper(vol.shape[1], sp_in[1])
    wz = axis_taper(vol.shape[2], sp_in[2])
    w_src = wx[:, None, None] * wy[None, :, None] * wz[None, None, :]

    mat = np.linalg.inv(src_aff) @ out_aff
    img_out = affine_transform(
        vol_s,
        matrix=mat[:3, :3],
        offset=mat[:3, 3],
        output_shape=out_shape,
        order=1,
        mode="constant",
        cval=0.0,
        prefilter=False,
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


def scale_to_i16(arr: np.ndarray) -> Tuple[np.ndarray, int, int]:
    clean = np.nan_to_num(arr, nan=0.0, posinf=0.0, neginf=0.0)
    nz = clean[clean > 1e-4]
    if nz.size < 100:
        return np.zeros(clean.shape, dtype=np.int16), 2000, 1000
    lo = float(np.percentile(clean, 0.5))
    hi = float(np.percentile(clean, 99.5))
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


def main():
    print("\n=== BUILD TALL IN-VIVO 3D KNEE (effusion 4-series co-registered fusion) ===")
    series_map = {}
    for sub in sorted(EFF_DIR.iterdir()):
        if not sub.is_dir():
            continue
        desc, vol, aff, center, sp = load_dicom_series(sub)
        series_map[desc] = (vol, aff, center, sp)

    for k in ("SAG PD", "AX PD FS", "COR PD FS", "SAG T2 FS"):
        if k not in series_map:
            raise RuntimeError(f"Missing expected series '{k}' (found: {list(series_map.keys())})")

    # Compute small Z-rotation correction from AX PD FS in-plane row direction so patella points straight Anterior (+Y)
    _ax_vol, ax_aff, ax_center, _ax_sp = series_map["AX PD FS"]
    ax_row = ax_aff[:3, 0] / np.linalg.norm(ax_aff[:3, 0])
    # Angle between ax_row and +R [1,0,0] (or -R [-1,0,0] if flipped)
    dot_x = float(ax_row[0])
    if dot_x < 0:
        ang = float(np.arctan2(-ax_row[1], -ax_row[0]))
    else:
        ang = float(np.arctan2(ax_row[1], ax_row[0]))
    print(f"  AX PD FS coil tilt around Z: {np.degrees(ang):.2f} deg")
    apply_ang = -ang if abs(np.degrees(ang)) <= 12.0 else 0.0
    ca, sa = np.cos(apply_ang), np.sin(apply_ang)
    rot_z = np.eye(4, dtype=np.float64)
    rot_z[:2, :2] = [[ca, -sa], [sa, ca]]

    # Shift all series so AX PD FS joint center sits at (0, 0, 0) and apply inverse Z-rotation around joint center
    shift_to_origin = np.eye(4, dtype=np.float64)
    shift_to_origin[:3, 3] = -ax_center
    align_xform = rot_z @ shift_to_origin

    # Centered 0.95 mm isotropic RAS target grid covering 170 x 170 x 178 mm
    sp = 0.95
    shape = (180, 180, 188)
    grid_aff = np.eye(4, dtype=np.float64)
    grid_aff[0, 0] = sp
    grid_aff[1, 1] = sp
    grid_aff[2, 2] = sp
    grid_aff[:3, 3] = [-sp * (shape[0] - 1) * 0.5, -sp * (shape[1] - 1) * 0.5, -sp * (shape[2] - 1) * 0.5]
    print(f"  target grid: {shape}, sp={sp:.2f} mm, extent={np.round(np.array(shape)*sp,1).tolist()} mm")

    resampled: Dict[str, Tuple[np.ndarray, np.ndarray]] = {}
    for k, (vol, aff, _c, _sp) in series_map.items():
        aligned_aff = align_xform @ aff
        img_r, w_r = resample_with_slab_weight(vol, aligned_aff, shape, grid_aff, taper_mm=8.0)
        resampled[k] = (img_r, w_r)

    # Normalize intensity scale of each series strictly within shared central overlap box
    cx, cy, cz = shape[0] // 2, shape[1] // 2, shape[2] // 2
    rx, ry, rz = int(42 / sp), int(42 / sp), int(48 / sp)
    norm_r: Dict[str, Tuple[np.ndarray, np.ndarray]] = {}
    for k, (img_r, w_r) in resampled.items():
        core = img_r[cx - rx:cx + rx, cy - ry:cy + ry, cz - rz:cz + rz]
        wc = w_r[cx - rx:cx + rx, cy - ry:cy + ry, cz - rz:cz + rz]
        vals = core[(wc > 0.7) & (core > 1e-3)]
        if vals.size < 200:
            vals = img_r[(w_r > 0.5) & (img_r > 1e-3)]
        hi = float(np.percentile(vals, 98.8))
        lo = float(np.percentile(vals, 2.0))
        sc = np.clip((img_r - lo) / max(hi - lo, 1e-4), 0.0, 1.35).astype(np.float32)
        norm_r[k] = (sc, w_r)
        print(f"  [norm] {k:10s} core lo={lo:.1f} hi={hi:.1f}")

    # Fuse the 3 orthogonal FS volumes into crisp isotropic fs_3d
    i_st2, w_st2 = norm_r["SAG T2 FS"]
    i_cpd, w_cpd = norm_r["COR PD FS"]
    i_apd, w_apd = norm_r["AX PD FS"]
    w_fs_sum = 1.15 * w_st2 + 1.15 * w_cpd + 1.0 * w_apd
    fs_3d = np.where(w_fs_sum > 1e-3, (1.15 * w_st2 * i_st2 + 1.15 * w_cpd * i_cpd + 1.0 * w_apd * i_apd) / np.maximum(w_fs_sum, 1e-3), 0.0)
    fs_3d = norm_01(fs_3d)

    # Smooth non-FS PD volume (native bright-fat SAG PD, feathered seamlessly with tissue-matched fs_3d near outer edges)
    i_spd, w_spd = norm_r["SAG PD"]
    pd_est_from_fs = norm_01(np.power(np.clip(fs_3d, 0.0, 1.0), 0.85) * 0.85)
    pd_blend = np.where(
        w_spd + (1.0 - w_spd) * (w_fs_sum > 0.05) > 1e-3,
        w_spd * i_spd + (1.0 - w_spd) * pd_est_from_fs * np.clip(w_fs_sum, 0.0, 1.0),
        0.0,
    )
    pd_3d = norm_01(pd_blend)

    fg = (np.maximum(fs_3d, pd_3d) > 0.045)
    fg = binary_closing(fg, iterations=2)
    for z in range(shape[2]):
        fg[:, :, z] = binary_fill_holes(fg[:, :, z])
    fg = binary_dilation(fg, iterations=1)
    fg_soft = np.clip(gaussian_filter(fg.astype(np.float32), sigma=0.7) * 1.35, 0.0, 1.0)

    fs_3d *= fg_soft
    pd_3d *= fg_soft

    # Mid-axial border occupancy verification
    mid_ax = fs_3d[:, :, shape[2] // 2]
    print(f"  mid-axial border occupancy: L={np.mean(mid_ax[0,:]>0.12):.3f} R={np.mean(mid_ax[-1,:]>0.12):.3f} T={np.mean(mid_ax[:,0]>0.12):.3f} B={np.mean(mid_ax[:,-1]>0.12):.3f}")

    # Fluid probability: bright on FS (T2/PD FS), dark-to-intermediate on non-FS PD
    fluid_prob = sigmoid((fs_3d - 0.56) * 10.5) * sigmoid((0.68 - (pd_3d - fs_3d)) * 5.0) * fg_soft
    # T1w: bright marrow & subcut fat (from pd_3d), dark joint fluid/effusion, dark cortex/menisci/ligaments
    t1_3d = norm_01(pd_3d * (1.0 - 0.72 * fluid_prob)) * fg_soft
    # T2w: bright joint effusion/fluid + intermediate marrow/cartilage + dark menisci/ACL/PCL
    t2_3d = norm_01(0.62 * pd_3d + 0.55 * fs_3d + 0.35 * fluid_prob) * fg_soft
    # STIR: native multi-plane fat-suppressed clinical knee
    stir_3d = fs_3d.copy()

    rdir = OUT_DIR / "knee"
    rdir.mkdir(parents=True, exist_ok=True)
    contrasts = ["T1", "T2", "PD", "STIR"]
    raw_vols = {"T1": t1_3d, "T2": t2_3d, "PD": pd_3d, "STIR": stir_3d}
    files_map, wl_map, i16_vols, sizes_mb = {}, {}, {}, {}
    for c in contrasts:
        vi16, w, l = scale_to_i16(raw_vols[c])
        fn = f"{c.lower()}.nii.gz"
        mb = save_vol(vi16, sp, rdir / fn)
        files_map[c] = f"/volumes/knee/{fn}"
        wl_map[c] = {"window": w, "level": l}
        i16_vols[c] = vi16
        sizes_mb[c] = round(mb, 2)
        print(f"  [saved] knee/{fn} ({mb:.2f} MB, dims={list(shape)}, sp={sp:.2f} mm)")

    save_verify_png("knee", i16_vols, sp, contrasts)
    manifest = {
        "id": "knee",
        "label": "Knee (Full 3D)",
        "dims": list(shape),
        "spacingMm": [round(sp, 4)] * 3,
        "extentMm": [round(shape[i] * sp, 2) for i in range(3)],
        "defaultFovMm": 180,
        "defaultFovReadMm": 180,
        "defaultFovPhaseMm": 180,
        "contrasts": contrasts,
        "files": files_map,
        "sizesMb": sizes_mb,
        "defaultWindowLevel": wl_map,
        "sourceAttribution": "micheal22/knee-mri-demo-data (in-vivo clinical knee, fused SAG PD + AX PD FS + COR PD FS + SAG T2 FS, 178mm S-I)",
    }
    (rdir / "manifest.json").write_text(json.dumps(manifest, indent=2))

    # Remove obsolete public/volumes/spine/ directory if still present
    old_spine = OUT_DIR / "spine"
    if old_spine.exists():
        shutil.rmtree(old_spine)
        print(f"  [cleaned] removed obsolete {old_spine}")

    # Rebuild public/volumes/index.json
    index = {}
    for r in ("brain", "cervical", "thoracic", "lumbar", "knee", "abdomen"):
        mp = OUT_DIR / r / "manifest.json"
        if mp.exists():
            index[r] = json.loads(mp.read_text())
    (OUT_DIR / "index.json").write_text(json.dumps(index, indent=2))
    print(f"[done] Updated {OUT_DIR / 'index.json'} ({len(index)} volumes)")


if __name__ == "__main__":
    main()
