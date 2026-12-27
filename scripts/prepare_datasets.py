#!/usr/bin/env python3
"""
prepare_datasets.py
Downloads, standardizes, aligns, and bundles real human clinical 3D MRI volumes
for Brain, Spine, Knee, and Abdomen into public/volumes/{region}/.

NO synthetic geometric phantoms are used anywhere in this script.
Supports:
  --fetch-only     Download raw datasets into scripts/.cache/ (requires internet)
  --process-only   Standardize cached data into public/volumes/ (100% offline)
  (no flags)       Run both fetch and process stages
"""

from __future__ import annotations

import argparse
import io
import json
import math
import os
import re
import struct
import sys
import zipfile
import zlib
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import numpy as np

ROOT_DIR = Path(__file__).resolve().parent.parent
CACHE_DIR = Path(__file__).resolve().parent / ".cache"
OUT_DIR = ROOT_DIR / "public" / "volumes"
PREVIEW_DIR = Path(__file__).resolve().parent / "verify_previews"

USER_AGENT = "MRI-Console-Simulator/1.0 (https://localhost)"


def ensure_dirs() -> None:
    for region in ("brain", "spine", "knee", "abdomen"):
        (CACHE_DIR / region).mkdir(parents=True, exist_ok=True)
        (OUT_DIR / region).mkdir(parents=True, exist_ok=True)
    PREVIEW_DIR.mkdir(parents=True, exist_ok=True)


def http_get_bytes(url: str, headers: Optional[Dict[str, str]] = None, timeout: int = 120) -> bytes:
    import requests
    hdrs = {"User-Agent": USER_AGENT}
    if headers:
        hdrs.update(headers)
    resp = requests.get(url, headers=hdrs, timeout=timeout, allow_redirects=True)
    resp.raise_for_status()
    return resp.content


def http_get_json(url: str, timeout: int = 30) -> dict:
    import requests
    resp = requests.get(url, headers={"User-Agent": USER_AGENT}, timeout=timeout)
    resp.raise_for_status()
    return resp.json()


def download_file(url: str, dest: Path, min_bytes: int = 1024, timeout: int = 180) -> Path:
    import requests
    if dest.exists() and dest.stat().st_size >= min_bytes:
        print(f"  [cache hit] {dest.name} ({dest.stat().st_size / 1e6:.2f} MB)")
        return dest
    print(f"  [downloading] {url} -> {dest.name}")
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(dest.suffix + ".part")
    with requests.get(url, headers={"User-Agent": USER_AGENT}, stream=True, timeout=timeout, allow_redirects=True) as r:
        r.raise_for_status()
        total = 0
        with open(tmp, "wb") as f:
            for chunk in r.iter_content(chunk_size=1024 * 256):
                if chunk:
                    f.write(chunk)
                    total += len(chunk)
    if total < min_bytes:
        tmp.unlink(missing_ok=True)
        raise RuntimeError(f"Downloaded file too small ({total} bytes) from {url}")
    tmp.replace(dest)
    print(f"  [saved] {dest.name} ({total / 1e6:.2f} MB)")
    return dest


class RemoteZipReader:
    """
    HTTP Range-based remote ZIP reader.
    Reads only the Central Directory + specific member entries without downloading
    multi-gigabyte archives.
    """

    def __init__(self, url: str):
        import requests
        self.url = url
        self.session = requests.Session()
        self.session.headers.update({"User-Agent": USER_AGENT})
        self.file_size = self._get_size()
        self.entries: Dict[str, dict] = {}
        self._load_central_directory()

    def _get_size(self) -> int:
        r = self.session.head(self.url, allow_redirects=True, timeout=30)
        if r.status_code == 200 and "Content-Length" in r.headers:
            return int(r.headers["Content-Length"])
        r = self.session.get(self.url, headers={"Range": "bytes=0-0"}, allow_redirects=True, timeout=30)
        if r.status_code == 206 and "Content-Range" in r.headers:
            return int(r.headers["Content-Range"].split("/")[-1])
        raise RuntimeError(f"Remote server does not report Content-Length or Range support: {self.url} ({r.status_code})")

    def _fetch_range(self, start: int, end_inclusive: int) -> bytes:
        r = self.session.get(
            self.url,
            headers={"Range": f"bytes={start}-{end_inclusive}"},
            allow_redirects=True,
            timeout=120,
        )
        if r.status_code not in (206, 200):
            raise RuntimeError(f"HTTP Range {start}-{end_inclusive} failed: {r.status_code}")
        return r.content

    def _load_central_directory(self) -> None:
        tail_size = min(65536 + 22, self.file_size)
        tail_start = self.file_size - tail_size
        tail = self._fetch_range(tail_start, self.file_size - 1)

        eocd_pos = tail.rfind(b"PK\x05\x06")
        if eocd_pos < 0:
            raise RuntimeError(f"Could not find ZIP EOCD in {self.url}")

        (
            _sig, _disk, _cd_disk, _entries_disk, _entries_total,
            cd_size, cd_offset, _comment_len
        ) = struct.unpack_from("<4sHHHHIIH", tail, eocd_pos)

        # Check ZIP64 EOCD locator
        if cd_size == 0xFFFFFFFF or cd_offset == 0xFFFFFFFF or _entries_total == 0xFFFF:
            loc_pos = tail.rfind(b"PK\x06\x07", 0, eocd_pos)
            if loc_pos < 0:
                raise RuntimeError("ZIP64 EOCD locator missing")
            _lsig, _ldisk, z64_offset, _total_disks = struct.unpack_from("<4sIQI", tail, loc_pos)
            z64 = self._fetch_range(z64_offset, z64_offset + 55)
            if z64[:4] != b"PK\x06\x06":
                raise RuntimeError("ZIP64 EOCD signature mismatch")
            (
                _zsig, _zsize, _ver_made, _ver_need, _zdisk, _zcd_disk,
                _zentries_disk, _zentries_total, cd_size, cd_offset
            ) = struct.unpack_from("<4sQHHIIQQQQ", z64, 0)

        cd_data = self._fetch_range(cd_offset, cd_offset + cd_size - 1)
        pos = 0
        while pos + 46 <= len(cd_data):
            if cd_data[pos:pos + 4] != b"PK\x01\x02":
                break
            (
                _sig, _vm, _vn, _flags, method, _mtime, _mdate, _crc,
                comp_size, uncomp_size, fn_len, extra_len, comment_len,
                _disk_start, _int_attr, _ext_attr, local_header_offset
            ) = struct.unpack_from("<4sHHHHHHIIIHHHHHII", cd_data, pos)
            fn_start = pos + 46
            ex_start = fn_start + fn_len
            name = cd_data[fn_start:ex_start].decode("utf-8", errors="replace")
            extra = cd_data[ex_start:ex_start + extra_len]
            pos = ex_start + extra_len + comment_len

            # Parse ZIP64 extra field if needed
            if comp_size == 0xFFFFFFFF or uncomp_size == 0xFFFFFFFF or local_header_offset == 0xFFFFFFFF:
                ep = 0
                while ep + 4 <= len(extra):
                    eid, esize = struct.unpack_from("<HH", extra, ep)
                    ep += 4
                    edata = extra[ep:ep + esize]
                    ep += esize
                    if eid == 0x0001:
                        off = 0
                        if uncomp_size == 0xFFFFFFFF and off + 8 <= len(edata):
                            uncomp_size = struct.unpack_from("<Q", edata, off)[0]
                            off += 8
                        if comp_size == 0xFFFFFFFF and off + 8 <= len(edata):
                            comp_size = struct.unpack_from("<Q", edata, off)[0]
                            off += 8
                        if local_header_offset == 0xFFFFFFFF and off + 8 <= len(edata):
                            local_header_offset = struct.unpack_from("<Q", edata, off)[0]
                            off += 8

            self.entries[name] = {
                "method": method,
                "comp_size": comp_size,
                "uncomp_size": uncomp_size,
                "offset": local_header_offset,
            }

    def list_names(self) -> List[str]:
        return list(self.entries.keys())

    def read_entry(self, name: str) -> bytes:
        info = self.entries[name]
        lh_offset = info["offset"]
        lh = self._fetch_range(lh_offset, lh_offset + 29)
        if lh[:4] != b"PK\x03\x04":
            raise RuntimeError(f"Bad local header for {name}")
        fn_len, extra_len = struct.unpack_from("<HH", lh, 26)
        data_start = lh_offset + 30 + fn_len + extra_len
        comp_size = info["comp_size"]
        if comp_size == 0:
            return b""
        payload = self._fetch_range(data_start, data_start + comp_size - 1)
        if info["method"] == 0:
            return payload
        elif info["method"] == 8:
            return zlib.decompress(payload, -15)
        else:
            raise RuntimeError(f"Unsupported ZIP compression method {info['method']} for {name}")


# ---------------------------------------------------------------------------
# Pure-Python Fetch Stage
# ---------------------------------------------------------------------------

def fetch_brain() -> dict:
    print("\n=== FETCH: BRAIN ===")
    bdir = CACHE_DIR / "brain"
    meta: dict = {"source": "niivue-demo-images", "files": {}}

    base_urls = [
        "https://raw.githubusercontent.com/niivue/niivue-demo-images/main",
        "https://raw.githubusercontent.com/neurolabusc/niivue-images/main",
    ]
    targets = {
        "t1": ["chris_t1.nii.gz"],
        "t2": ["chris_t2.nii.gz"],
        "pd": ["chris_PD.nii.gz", "chris_pd.nii.gz"],
        "flair": ["FLAIR.nii.gz", "FLAIR2D.nii.gz"],
    }
    for key, candidates in targets.items():
        got = None
        for base in base_urls:
            for cand in candidates:
                dest = bdir / cand
                if dest.exists() and dest.stat().st_size > 10000:
                    got = dest
                    break
                try:
                    got = download_file(f"{base}/{cand}", dest, min_bytes=10000)
                    break
                except Exception as exc:
                    print(f"  [warn] {base}/{cand} failed: {exc}")
            if got:
                break
        if got:
            meta["files"][key] = got.name
        elif key != "flair":
            raise RuntimeError(f"Failed to download required Brain contrast: {key}")
    (bdir / "meta.json").write_text(json.dumps(meta, indent=2))
    return meta


def fetch_spine() -> dict:
    print("\n=== FETCH: SPINE ===")
    sdir = CACHE_DIR / "spine"
    meta_path = sdir / "meta.json"
    if meta_path.exists():
        meta = json.loads(meta_path.read_text())
        if all((sdir / f).exists() for f in meta.get("files", {}).values()) and meta.get("files"):
            print(f"  [cache hit] Spine already fetched: {meta['source']}")
            return meta

    # Primary 1: Zenodo 10159290 (SPIDER Lumbar Spine MRI) via HTTP Range ZIP
    try:
        print("  [probe] Zenodo 10159290 (SPIDER Lumbar Spine MRI)...")
        rec = http_get_json("https://zenodo.org/api/records/10159290")
        zip_file = next((f for f in rec.get("files", []) if "images" in f["key"].lower() and f["key"].endswith(".zip")), None)
        if zip_file:
            url = zip_file["links"]["self"]
            rz = RemoteZipReader(url)
            names = rz.list_names()
            print(f"  [zip] {zip_file['key']} has {len(names)} entries")
            # Group by subject ID: images/{id}_t1.mha, images/{id}_t2.mha, images/{id}_t2_SPACE.mha
            subjects: Dict[str, Dict[str, str]] = {}
            for n in names:
                m = re.search(r"(?:^|/)(\d+)_(t1|t2|t2_SPACE)\.mha$", n, re.IGNORECASE)
                if m:
                    sid, kind = m.group(1), m.group(2).lower()
                    subjects.setdefault(sid, {})[kind] = n
            # Prefer subject with t1 + t2_space, then t1 + t2
            paired_space = [sid for sid, d in subjects.items() if "t1" in d and "t2_space" in d]
            paired_both = [sid for sid, d in subjects.items() if "t1" in d and "t2" in d]
            chosen_sid = None
            t2_key = "t2"
            if paired_space:
                chosen_sid = sorted(paired_space, key=lambda s: int(s))[0]
                t2_key = "t2_space"
            elif paired_both:
                # Pick one with largest T2 compressed size (likely more slices / better resolution)
                chosen_sid = max(paired_both, key=lambda s: rz.entries[subjects[s]["t2"]]["comp_size"])
                t2_key = "t2"
            if chosen_sid:
                d = subjects[chosen_sid]
                t1_name = d["t1"]
                t2_name = d[t2_key]
                print(f"  [range-extract] SPIDER subject {chosen_sid}: {t1_name}, {t2_name}")
                t1_dest = sdir / f"spider_{chosen_sid}_t1.mha"
                t2_dest = sdir / f"spider_{chosen_sid}_{t2_key}.mha"
                t1_dest.write_bytes(rz.read_entry(t1_name))
                t2_dest.write_bytes(rz.read_entry(t2_name))
                # Also grab regular t2 if we grabbed t2_space just in case
                files = {"t1": t1_dest.name, "t2": t2_dest.name}
                if t2_key == "t2_space" and "t2" in d:
                    t2r_dest = sdir / f"spider_{chosen_sid}_t2.mha"
                    t2r_dest.write_bytes(rz.read_entry(d["t2"]))
                    files["t2_sag"] = t2r_dest.name
                meta = {
                    "source": "SPIDER Lumbar Spine MRI (Zenodo 10159290)",
                    "subject": chosen_sid,
                    "format": "mha",
                    "files": files,
                    "attribution": "SPIDER Lumbar Spine MRI Dataset, Zenodo 10.5281/zenodo.10159290",
                }
                meta_path.write_text(json.dumps(meta, indent=2))
                return meta
    except Exception as exc:
        print(f"  [warn] SPIDER Zenodo 10159290 failed: {exc}")

    # Fallback 1: Spinal Cord Toolbox sct_example_data
    try:
        print("  [fallback 1] sct_example_data...")
        zpath = download_file(
            "https://github.com/spinalcordtoolbox/sct_example_data/releases/download/r20180525/20180525_sct_example_data.zip",
            sdir / "sct_example_data.zip",
            min_bytes=1_000_000,
        )
        with zipfile.ZipFile(zpath, "r") as zf:
            names = zf.namelist()
            t1_cand = next((n for n in names if n.endswith("t1/t1.nii.gz")), None)
            t2_cand = next((n for n in names if n.endswith("t2/t2.nii.gz")), None)
            t2s_cand = next((n for n in names if n.endswith("t2s/t2s.nii.gz")), None)
            if t1_cand and t2_cand:
                (sdir / "sct_t1.nii.gz").write_bytes(zf.read(t1_cand))
                (sdir / "sct_t2.nii.gz").write_bytes(zf.read(t2_cand))
                files = {"t1": "sct_t1.nii.gz", "t2": "sct_t2.nii.gz"}
                if t2s_cand:
                    (sdir / "sct_t2s.nii.gz").write_bytes(zf.read(t2s_cand))
                    files["t2s"] = "sct_t2s.nii.gz"
                meta = {
                    "source": "Spinal Cord Toolbox sct_example_data (3D Spine T1/T2)",
                    "format": "nifti",
                    "files": files,
                    "attribution": "Spinal Cord Toolbox Example Data (spinalcordtoolbox/sct_example_data)",
                }
                meta_path.write_text(json.dumps(meta, indent=2))
                return meta
    except Exception as exc:
        print(f"  [warn] sct_example_data failed: {exc}")

    # Fallback 2: OpenNeuro ds001919 spine-generic
    try:
        print("  [fallback 2] OpenNeuro ds001919 sub-unf01...")
        t1_dest = download_file(
            "https://s3.amazonaws.com/openneuro.org/ds001919/sub-unf01/anat/sub-unf01_T1w.nii.gz",
            sdir / "sub-unf01_T1w.nii.gz",
            min_bytes=100_000,
        )
        t2_dest = download_file(
            "https://s3.amazonaws.com/openneuro.org/ds001919/sub-unf01/anat/sub-unf01_T2w.nii.gz",
            sdir / "sub-unf01_T2w.nii.gz",
            min_bytes=100_000,
        )
        meta = {
            "source": "Spine-Generic Multi-Subject (OpenNeuro ds001919)",
            "subject": "sub-unf01",
            "format": "nifti",
            "files": {"t1": t1_dest.name, "t2": t2_dest.name},
            "attribution": "Spine-Generic Multi-Subject Dataset, OpenNeuro ds001919",
        }
        meta_path.write_text(json.dumps(meta, indent=2))
        return meta
    except Exception as exc:
        print(f"  [warn] OpenNeuro ds001919 failed: {exc}")

    raise RuntimeError("All Spine open-access dataset sources failed.")


def fetch_knee() -> dict:
    print("\n=== FETCH: KNEE ===")
    kdir = CACHE_DIR / "knee"
    meta_path = kdir / "meta.json"
    if meta_path.exists():
        meta = json.loads(meta_path.read_text())
        if all((kdir / f).exists() for f in meta.get("files", {}).values()) and meta.get("files"):
            print(f"  [cache hit] Knee already fetched: {meta['source']}")
            return meta

    # Primary 1: OpenMSK example 3D knee MRI (.nrrd)
    try:
        print("  [probe] OpenMSK example .nrrd...")
        html = http_get_bytes("https://openmsk.com", timeout=30).decode("utf-8", errors="ignore")
        nrrd_links = re.findall(r'href=["\']([^"\']*\.nrrd[^"\']*)["\']', html, re.IGNORECASE)
        if not nrrd_links:
            # Check /example or similar subpages
            sub_links = re.findall(r'href=["\'](/[^"\']*(?:example|data|sample)[^"\']*)["\']', html, re.IGNORECASE)
            for sl in sub_links[:4]:
                try:
                    sub_html = http_get_bytes(f"https://openmsk.com{sl}", timeout=20).decode("utf-8", errors="ignore")
                    nrrd_links.extend(re.findall(r'href=["\']([^"\']*\.nrrd[^"\']*)["\']', sub_html, re.IGNORECASE))
                except Exception:
                    pass
        for link in nrrd_links:
            full_url = link if link.startswith("http") else f"https://openmsk.com{'' if link.startswith('/') else '/'}{link}"
            print(f"  [found OpenMSK link] {full_url}")
            try:
                dest = download_file(full_url, kdir / "openmsk_knee.nrrd", min_bytes=500_000)
                meta = {
                    "source": "OpenMSK Example 3D Knee MRI (Fat-Sat GRE)",
                    "format": "nrrd",
                    "native_contrast": "stir",
                    "files": {"primary": dest.name},
                    "attribution": "OpenMSK Example Knee MRI (openmsk.com / gattia/OpenMSK)",
                }
                meta_path.write_text(json.dumps(meta, indent=2))
                return meta
            except Exception as e2:
                print(f"  [warn] OpenMSK link failed: {e2}")
    except Exception as exc:
        print(f"  [warn] OpenMSK probe failed: {exc}")

    # Primary 2: Check gattia/OpenMSK GitHub repo
    try:
        print("  [probe] GitHub gattia/OpenMSK API...")
        tree = http_get_json("https://api.github.com/repos/gattia/OpenMSK/git/trees/main?recursive=1", timeout=20)
        for item in tree.get("tree", []):
            p = item.get("path", "")
            if p.lower().endswith((".nrrd", ".nii.gz")) and "label" not in p.lower() and "seg" not in p.lower():
                url = f"https://raw.githubusercontent.com/gattia/OpenMSK/main/{p}"
                ext = ".nii.gz" if p.lower().endswith(".nii.gz") else ".nrrd"
                dest = download_file(url, kdir / f"openmsk_gh{ext}", min_bytes=100_000)
                meta = {
                    "source": "OpenMSK GitHub Knee MRI",
                    "format": "nifti" if ext == ".nii.gz" else "nrrd",
                    "native_contrast": "stir",
                    "files": {"primary": dest.name},
                    "attribution": "OpenMSK (github.com/gattia/OpenMSK)",
                }
                meta_path.write_text(json.dumps(meta, indent=2))
                return meta
    except Exception as exc:
        print(f"  [warn] OpenMSK GitHub probe failed: {exc}")

    # Fallback 1: Zenodo 18459637 (In vivo validation dataset for dynamic volumetric MRI)
    try:
        print("  [fallback 1] Zenodo 18459637 (Dynamic Volumetric Knee/Thigh MRI)...")
        rec = http_get_json("https://zenodo.org/api/records/18459637")
        files_list = rec.get("files", [])
        # Direct anatomy.nii.gz or zip containing it
        anat_direct = [f for f in files_list if "anatomy" in f["key"].lower() and f["key"].endswith(".nii.gz")]
        if anat_direct:
            f0 = anat_direct[0]
            dest = download_file(f0["links"]["self"], kdir / "zenodo_18459637_anatomy.nii.gz", min_bytes=100_000)
            files = {"primary": dest.name}
            outphase = [f for f in files_list if "outphase" in f["key"].lower() and f["key"].endswith(".nii.gz")]
            if outphase:
                d2 = download_file(outphase[0]["links"]["self"], kdir / "zenodo_18459637_outphase.nii.gz", min_bytes=50_000)
                files["outphase"] = d2.name
            meta = {
                "source": "Dynamic Volumetric MRI (Zenodo 18459637)",
                "format": "nifti",
                "native_contrast": "t1",
                "files": files,
                "attribution": "In vivo validation dataset for dynamic volumetric MRI, Zenodo 10.5281/zenodo.18459637",
            }
            meta_path.write_text(json.dumps(meta, indent=2))
            return meta
        zips = [f for f in files_list if f["key"].endswith(".zip")]
        for zf_info in sorted(zips, key=lambda x: x.get("size", 10**12)):
            rz = RemoteZipReader(zf_info["links"]["self"])
            names = rz.list_names()
            anat = next((n for n in names if "anatomy" in n.lower() and n.endswith(".nii.gz")), None)
            if anat:
                dest = kdir / "zenodo_18459637_anatomy.nii.gz"
                dest.write_bytes(rz.read_entry(anat))
                files = {"primary": dest.name}
                meta = {
                    "source": "Dynamic Volumetric MRI (Zenodo 18459637)",
                    "format": "nifti",
                    "native_contrast": "t1",
                    "files": files,
                    "attribution": "In vivo validation dataset for dynamic volumetric MRI, Zenodo 10.5281/zenodo.18459637",
                }
                meta_path.write_text(json.dumps(meta, indent=2))
                return meta
    except Exception as exc:
        print(f"  [warn] Zenodo 18459637 failed: {exc}")

    # Fallback 2: Zenodo 10534328 (KneeBones3Dify)
    try:
        print("  [fallback 2] Zenodo 10534328 (KneeBones3Dify)...")
        rec = http_get_json("https://zenodo.org/api/records/10534328")
        for f in rec.get("files", []):
            key = f["key"].lower()
            if key.endswith(".zip"):
                rz = RemoteZipReader(f["links"]["self"])
                names = rz.list_names()
                print(f"  [zip] {f['key']} ({len(names)} entries), sample: {names[:8]}")
                vol = next(
                    (n for n in names if n.lower().endswith((".nii.gz", ".nii", ".nrrd", ".mha"))
                     and "mask" not in n.lower() and "label" not in n.lower() and "seg" not in n.lower()),
                    None,
                )
                if vol:
                    ext = ".nii.gz" if vol.lower().endswith(".nii.gz") else Path(vol).suffix.lower()
                    dest = kdir / f"kneebones_sample{ext}"
                    dest.write_bytes(rz.read_entry(vol))
                    fmt = "nifti" if ext in (".nii.gz", ".nii") else ext.lstrip(".")
                    meta = {
                        "source": "KneeBones3Dify Knee MRI (Zenodo 10534328)",
                        "format": fmt,
                        "native_contrast": "t2",
                        "files": {"primary": dest.name},
                        "attribution": "KneeBones3Dify Annotated Dataset, Zenodo 10.5281/zenodo.10534328",
                    }
                    meta_path.write_text(json.dumps(meta, indent=2))
                    return meta
    except Exception as exc:
        print(f"  [warn] Zenodo 10534328 failed: {exc}")

    # Fallback 3: General Zenodo API search for open-access 3D knee MRI nii.gz
    try:
        print("  [fallback 3] Zenodo API search for knee MRI...")
        q = http_get_json("https://zenodo.org/api/records?q=knee+MRI+nii.gz&size=8&sort=mostrecent")
        for hit in q.get("hits", {}).get("hits", []):
            rid = hit.get("id")
            title = hit.get("metadata", {}).get("title", "")
            for f in hit.get("files", []):
                if f["key"].lower().endswith((".nii.gz", ".nrrd")) and f.get("size", 0) > 500_000 and f.get("size", 0) < 80_000_000:
                    low = f["key"].lower()
                    if any(b in low for b in ("mask", "label", "seg", "brain", "spine", "abdomen")):
                        continue
                    ext = ".nii.gz" if low.endswith(".nii.gz") else ".nrrd"
                    dest = download_file(f["links"]["self"], kdir / f"zenodo_{rid}_{f['key']}", min_bytes=500_000)
                    meta = {
                        "source": f"{title} (Zenodo {rid})",
                        "format": "nifti" if ext == ".nii.gz" else "nrrd",
                        "native_contrast": "pd",
                        "files": {"primary": dest.name},
                        "attribution": f"{title}, Zenodo {rid}",
                    }
                    meta_path.write_text(json.dumps(meta, indent=2))
                    return meta
    except Exception as exc:
        print(f"  [warn] Zenodo search failed: {exc}")

    raise RuntimeError("All Knee open-access dataset sources failed.")


def fetch_abdomen() -> dict:
    print("\n=== FETCH: ABDOMEN ===")
    adir = CACHE_DIR / "abdomen"
    meta_path = adir / "meta.json"
    if meta_path.exists():
        meta = json.loads(meta_path.read_text())
        if meta.get("format") == "dicom_dirs":
            t1d = adir / meta["t1_dir"]
            t2d = adir / meta["t2_dir"]
            if t1d.exists() and t2d.exists() and any(t1d.glob("*.dcm")) and any(t2d.glob("*.dcm")):
                print(f"  [cache hit] Abdomen already fetched: {meta['source']}")
                return meta
        elif all((adir / f).exists() for f in meta.get("files", {}).values()) and meta.get("files"):
            print(f"  [cache hit] Abdomen already fetched: {meta['source']}")
            return meta

    # Primary 1: CHAOS Healthy Abdominal MRI (Zenodo 3362844) via HTTP Range ZIP
    try:
        print("  [probe] Zenodo 3362844 (CHAOS Abdominal MRI)...")
        rec = http_get_json("https://zenodo.org/api/records/3362844")
        zip_file = next((f for f in rec.get("files", []) if "chaos_train" in f["key"].lower() and f["key"].endswith(".zip")), None)
        if zip_file:
            rz = RemoteZipReader(zip_file["links"]["self"])
            names = rz.list_names()
            print(f"  [zip] {zip_file['key']} has {len(names)} entries")
            # Try Subject 1 or 2 with both T1DUAL InPhase and T2SPIR
            for subj in ("1", "2", "3", "5"):
                t1_entries = sorted([n for n in names if f"MR/{subj}/T1DUAL/DICOM_anon/InPhase/" in n and n.lower().endswith(".dcm")])
                t2_entries = sorted([n for n in names if f"MR/{subj}/T2SPIR/DICOM_anon/" in n and n.lower().endswith(".dcm")])
                if len(t1_entries) >= 20 and len(t2_entries) >= 20:
                    print(f"  [range-extract] CHAOS MR Subject {subj}: {len(t1_entries)} T1 InPhase + {len(t2_entries)} T2 SPIR slices")
                    t1_dir = adir / f"chaos_mr{subj}_t1"
                    t2_dir = adir / f"chaos_mr{subj}_t2spir"
                    t1_dir.mkdir(parents=True, exist_ok=True)
                    t2_dir.mkdir(parents=True, exist_ok=True)
                    for n in t1_entries:
                        out = t1_dir / Path(n).name
                        if not out.exists():
                            out.write_bytes(rz.read_entry(n))
                    for n in t2_entries:
                        out = t2_dir / Path(n).name
                        if not out.exists():
                            out.write_bytes(rz.read_entry(n))
                    meta = {
                        "source": f"CHAOS Healthy Abdominal MRI Subject {subj} (T1 InPhase + T2 SPIR)",
                        "format": "dicom_dirs",
                        "t1_dir": t1_dir.name,
                        "t2_dir": t2_dir.name,
                        "t2_is_fatsat": True,
                        "attribution": "CHAOS Challenge Healthy Abdominal MR Dataset, Zenodo 10.5281/zenodo.3362844",
                    }
                    meta_path.write_text(json.dumps(meta, indent=2))
                    return meta
    except Exception as exc:
        print(f"  [warn] CHAOS Zenodo 3362844 failed: {exc}")

    # Fallback 1: AMOS22 MRI on HuggingFace
    try:
        print("  [fallback 1] HuggingFace MedOtter/amos22-mri-dataset...")
        tree = http_get_json("https://huggingface.co/api/datasets/MedOtter/amos22-mri-dataset/tree/main", timeout=30)
        def find_nii(items, prefix=""):
            for it in items:
                p = it.get("path", "")
                if it.get("type") == "file" and p.endswith(".nii.gz") and "images" in p.lower() and "label" not in p.lower():
                    return p
            for it in items:
                if it.get("type") == "directory" and "label" not in it.get("path", "").lower():
                    sub = http_get_json(f"https://huggingface.co/api/datasets/MedOtter/amos22-mri-dataset/tree/main/{it['path']}", timeout=30)
                    found = find_nii(sub, it["path"])
                    if found:
                        return found
            return None
        nii_path = find_nii(tree)
        if nii_path:
            url = f"https://huggingface.co/datasets/MedOtter/amos22-mri-dataset/resolve/main/{nii_path}"
            dest = download_file(url, adir / f"amos22_{Path(nii_path).name}", min_bytes=200_000)
            meta = {
                "source": "AMOS22 Abdominal MRI",
                "format": "nifti",
                "native_contrast": "t1",
                "files": {"primary": dest.name},
                "attribution": "AMOS22 MRI Dataset (MedOtter/amos22-mri-dataset, CC-BY-4.0)",
            }
            meta_path.write_text(json.dumps(meta, indent=2))
            return meta
    except Exception as exc:
        print(f"  [warn] AMOS22 HuggingFace failed: {exc}")

    # Fallback 2: TotalSegmentator MRI Zenodo 11367005
    try:
        print("  [fallback 2] Zenodo 11367005 (TotalSegmentator MRI)...")
        rec = http_get_json("https://zenodo.org/api/records/11367005")
        zips = [f for f in rec.get("files", []) if f["key"].endswith(".zip")]
        if zips:
            rz = RemoteZipReader(zips[0]["links"]["self"])
            names = rz.list_names()
            cand = next((n for n in names if n.endswith("mri.nii.gz")), None)
            if cand:
                dest = adir / "totalseg_mri.nii.gz"
                dest.write_bytes(rz.read_entry(cand))
                meta = {
                    "source": "TotalSegmentator MRI (Zenodo 11367005)",
                    "format": "nifti",
                    "native_contrast": "t1",
                    "files": {"primary": dest.name},
                    "attribution": "TotalSegmentator MRI Dataset, Zenodo 10.5281/zenodo.11367005",
                }
                meta_path.write_text(json.dumps(meta, indent=2))
                return meta
    except Exception as exc:
        print(f"  [warn] TotalSegmentator MRI failed: {exc}")

    raise RuntimeError("All Abdomen open-access dataset sources failed.")


# ---------------------------------------------------------------------------
# Offline Medical Image Readers (NIfTI, MHA, NRRD, DICOM)
# ---------------------------------------------------------------------------

def load_mha_as_nifti(path: Path):
    """Pure-Python MetaImage (.mha) parser returning a canonical RAS Nifti1Image."""
    import nibabel as nib

    dtype_map = {
        "MET_CHAR": np.int8,
        "MET_UCHAR": np.uint8,
        "MET_SHORT": np.int16,
        "MET_USHORT": np.uint16,
        "MET_INT": np.int32,
        "MET_UINT": np.uint32,
        "MET_LONG": np.int64,
        "MET_ULONG": np.uint64,
        "MET_FLOAT": np.float32,
        "MET_DOUBLE": np.float64,
    }
    raw = path.read_bytes()
    header: Dict[str, str] = {}
    pos = 0
    while pos < len(raw):
        nl = raw.find(b"\n", pos)
        if nl < 0:
            break
        line = raw[pos:nl].decode("ascii", errors="ignore").strip()
        pos = nl + 1
        if not line or line.startswith("#"):
            continue
        if "=" in line:
            k, v = line.split("=", 1)
            k, v = k.strip(), v.strip()
            header[k] = v
            if k == "ElementDataFile":
                break

    dim_size = [int(x) for x in header["DimSize"].split()]
    spacing = [float(x) for x in header.get("ElementSpacing", "1 1 1").split()]
    offset = [float(x) for x in header.get("Offset", "0 0 0").split()]
    tm_vals = [float(x) for x in header.get("TransformMatrix", "1 0 0 0 1 0 0 0 1").split()]
    tmat = np.array(tm_vals, dtype=np.float64).reshape(3, 3)
    elem_type = header["ElementType"]
    np_dtype = np.dtype(dtype_map[elem_type])
    if header.get("BinaryDataByteOrderMSB", "False").lower() == "true":
        np_dtype = np_dtype.newbyteorder(">")
    else:
        np_dtype = np_dtype.newbyteorder("<")

    payload = raw[pos:]
    if header.get("CompressedData", "False").lower() == "true":
        payload = zlib.decompress(payload)

    arr = np.frombuffer(payload, dtype=np_dtype)
    expected = int(np.prod(dim_size))
    if arr.size != expected:
        raise RuntimeError(f"MHA size mismatch in {path.name}: got {arr.size}, expected {expected}")

    # MetaImage stores in (Z, Y, X) C-order; transpose to (X, Y, Z)
    vol = arr.reshape((dim_size[2], dim_size[1], dim_size[0])).transpose(2, 1, 0).astype(np.float32)

    # LPS affine (ITK/MetaImage TransformMatrix rows vs cols check) -> convert to RAS
    # Note: SPIDER .mha files store direction cosines transposed relative to column-major convention.
    # For symmetric/identity matrices (like t1.mha), tmat.T == tmat.
    lps_affine = np.eye(4, dtype=np.float64)
    lps_affine[:3, :3] = tmat.T @ np.diag(spacing)
    lps_affine[:3, 3] = offset
    lps_to_ras = np.diag([-1.0, -1.0, 1.0, 1.0])
    ras_affine = lps_to_ras @ lps_affine

    return nib.as_closest_canonical(nib.Nifti1Image(vol, ras_affine))


def load_nrrd_as_nifti(path: Path):
    import nibabel as nib
    import nrrd

    data, header = nrrd.read(str(path))
    vol = np.asarray(data, dtype=np.float32)
    if vol.ndim == 4:
        vol = vol[..., 0]

    affine = np.eye(4, dtype=np.float64)
    if "space directions" in header and header["space directions"] is not None:
        sd = []
        for vec in header["space directions"]:
            if vec is not None and not np.any(np.isnan(vec)):
                sd.append(np.asarray(vec, dtype=np.float64))
        if len(sd) == 3:
            affine[:3, :3] = np.column_stack(sd)
    elif "spacings" in header and header["spacings"] is not None:
        sp = [float(x) for x in header["spacings"][:3]]
        affine[:3, :3] = np.diag(sp)

    if "space origin" in header and header["space origin"] is not None:
        affine[:3, 3] = np.asarray(header["space origin"][:3], dtype=np.float64)

    space = str(header.get("space", "left-posterior-superior")).lower()
    if "left" in space and "posterior" in space:
        lps_to_ras = np.diag([-1.0, -1.0, 1.0, 1.0])
        affine = lps_to_ras @ affine

    return nib.as_closest_canonical(nib.Nifti1Image(vol, affine))


def load_dicom_dir_as_nifti(dpath: Path):
    import nibabel as nib
    import pydicom

    dcm_files = sorted(dpath.glob("*.dcm"))
    if not dcm_files:
        raise RuntimeError(f"No .dcm files in {dpath}")
    slices = [pydicom.dcmread(str(p)) for p in dcm_files]
    # Compute slice normal from first slice IOP
    iop = [float(x) for x in slices[0].ImageOrientationPatient]
    row_dir = np.array(iop[:3], dtype=np.float64)
    col_dir = np.array(iop[3:], dtype=np.float64)
    normal = np.cross(row_dir, col_dir)
    normal /= np.linalg.norm(normal)

    slices_with_pos = []
    for ds in slices:
        ipp = np.array([float(x) for x in ds.ImagePositionPatient], dtype=np.float64)
        proj = float(np.dot(ipp, normal))
        slices_with_pos.append((proj, ipp, ds))
    slices_with_pos.sort(key=lambda t: t[0])

    ps = [float(x) for x in slices_with_pos[0][2].PixelSpacing]
    row_spacing, col_spacing = ps[0], ps[1]
    if len(slices_with_pos) > 1:
        diffs = [slices_with_pos[i + 1][0] - slices_with_pos[i][0] for i in range(len(slices_with_pos) - 1)]
        slice_spacing = float(np.median([d for d in diffs if d > 1e-4]))
    else:
        slice_spacing = float(getattr(slices_with_pos[0][2], "SliceThickness", 1.0))

    # Build (X=cols, Y=rows, Z=slices) array
    rows = int(slices_with_pos[0][2].Rows)
    cols = int(slices_with_pos[0][2].Columns)
    nz = len(slices_with_pos)
    vol = np.zeros((cols, rows, nz), dtype=np.float32)
    for k, (_p, _ipp, ds) in enumerate(slices_with_pos):
        arr = ds.pixel_array.astype(np.float32)
        slope = float(getattr(ds, "RescaleSlope", 1.0))
        inter = float(getattr(ds, "RescaleIntercept", 0.0))
        arr = arr * slope + inter
        # DICOM pixel_array is (rows, cols) -> transpose to (cols, rows)
        vol[:, :, k] = arr.T

    origin = slices_with_pos[0][1]
    lps_affine = np.eye(4, dtype=np.float64)
    lps_affine[:3, 0] = row_dir * col_spacing
    lps_affine[:3, 1] = col_dir * row_spacing
    lps_affine[:3, 2] = normal * slice_spacing
    lps_affine[:3, 3] = origin
    lps_to_ras = np.diag([-1.0, -1.0, 1.0, 1.0])
    ras_affine = lps_to_ras @ lps_affine

    return nib.as_closest_canonical(nib.Nifti1Image(vol, ras_affine))


def load_nifti_ras(path: Path):
    import nibabel as nib
    img = nib.load(str(path))
    img = nib.as_closest_canonical(img)
    data = np.asarray(img.get_fdata(dtype=np.float32), dtype=np.float32)
    if data.ndim == 4:
        data = data[..., 0]
    return nib.Nifti1Image(data, img.affine.copy())


# ---------------------------------------------------------------------------
# Resampling, Normalization & Multi-Tissue Contrast Derivation
# ---------------------------------------------------------------------------

def world_extent_and_grid(ref_img, target_spacing: float, max_dim: int = 256):
    """Compute a clean centered canonical RAS grid covering the ref image."""
    shape = np.array(ref_img.shape[:3], dtype=np.int64)
    aff = ref_img.affine.astype(np.float64)
    corners_vox = np.array([
        [0, 0, 0, 1],
        [shape[0] - 1, 0, 0, 1],
        [0, shape[1] - 1, 0, 1],
        [0, 0, shape[2] - 1, 1],
        [shape[0] - 1, shape[1] - 1, 0, 1],
        [shape[0] - 1, 0, shape[2] - 1, 1],
        [0, shape[1] - 1, shape[2] - 1, 1],
        [shape[0] - 1, shape[1] - 1, shape[2] - 1, 1],
    ], dtype=np.float64).T
    corners_w = aff @ corners_vox
    w_min = corners_w[:3].min(axis=1)
    w_max = corners_w[:3].max(axis=1)
    extents = w_max - w_min

    spacing = target_spacing
    dims = np.ceil(extents / spacing).astype(int) + 1
    while np.max(dims) > max_dim:
        spacing *= 1.08
        dims = np.ceil(extents / spacing).astype(int) + 1

    center_w = 0.5 * (w_min + w_max)
    grid_aff = np.eye(4, dtype=np.float64)
    grid_aff[0, 0] = spacing
    grid_aff[1, 1] = spacing
    grid_aff[2, 2] = spacing
    grid_aff[:3, 3] = center_w - spacing * (dims - 1) * 0.5
    return tuple(int(d) for d in dims), float(spacing), grid_aff


def resample_to_grid(src_img, out_shape: Tuple[int, int, int], out_affine: np.ndarray, order: int = 1) -> np.ndarray:
    from scipy.ndimage import affine_transform

    src_data = np.asarray(src_img.get_fdata(dtype=np.float32), dtype=np.float32)
    src_data = np.nan_to_num(src_data, nan=0.0, posinf=0.0, neginf=0.0)
    # Map output voxel index -> world -> source voxel index
    mat = np.linalg.inv(src_img.affine) @ out_affine
    out = affine_transform(
        src_data,
        matrix=mat[:3, :3],
        offset=mat[:3, 3],
        output_shape=out_shape,
        order=order,
        mode="constant",
        cval=0.0,
        prefilter=(order > 1),
    )
    return np.clip(out.astype(np.float32), 0.0, None)


def norm_01(arr: np.ndarray, low_pct: float = 0.5, high_pct: float = 99.5, fg_only: bool = True) -> np.ndarray:
    vals = arr[arr > 1e-4] if fg_only else arr.ravel()
    if vals.size < 100:
        return np.zeros_like(arr, dtype=np.float32)
    lo = float(np.percentile(vals, low_pct))
    hi = float(np.percentile(vals, high_pct))
    if hi <= lo + 1e-6:
        return np.zeros_like(arr, dtype=np.float32)
    return np.clip((arr - lo) / (hi - lo), 0.0, 1.0).astype(np.float32)


def compute_foreground_mask(ref_norm: np.ndarray, thresh: float = 0.04) -> np.ndarray:
    from scipy.ndimage import binary_closing, binary_fill_holes, gaussian_filter, binary_dilation
    mask = ref_norm > thresh
    mask = binary_closing(mask, iterations=2)
    mask = binary_fill_holes(mask)
    mask = binary_dilation(mask, iterations=1)
    # Feather slightly so edges never show hard binary contours
    soft = gaussian_filter(mask.astype(np.float32), sigma=0.8)
    return np.clip(soft * 1.4, 0.0, 1.0).astype(np.float32)


def sigmoid(x: np.ndarray) -> np.ndarray:
    return (1.0 / (1.0 + np.exp(-np.clip(x, -20.0, 20.0)))).astype(np.float32)


def scale_to_int16(arr: np.ndarray) -> Tuple[np.ndarray, int, int]:
    """Scale float volume [0..1] or arbitrary to 0..4095 int16 with recommended W/L."""
    clean = np.nan_to_num(arr, nan=0.0, posinf=0.0, neginf=0.0)
    nz = clean[clean > 1e-4]
    if nz.size < 100:
        return np.zeros(clean.shape, dtype=np.int16), 2000, 1000
    lo = float(np.percentile(clean, 0.5))
    hi = float(np.percentile(clean, 99.5))
    if hi <= lo + 1e-6:
        hi = float(clean.max())
        lo = float(clean.min())
    scaled = np.clip((clean - lo) / max(hi - lo, 1e-6), 0.0, 1.0) * 4095.0
    out = np.rint(scaled).astype(np.int16)
    nz_out = out[out > 80]
    if nz_out.size > 100:
        p5 = float(np.percentile(nz_out, 5))
        p99 = float(np.percentile(nz_out, 98.5))
        window = max(400, int(round(p99 - p5 * 0.5)))
        level = max(200, int(round((p99 + p5 * 0.3) * 0.5)))
    else:
        window, level = 3200, 1600
    return out, window, level


def centered_ras_affine(shape: Tuple[int, int, int], spacing: float) -> np.ndarray:
    aff = np.eye(4, dtype=np.float64)
    aff[0, 0] = spacing
    aff[1, 1] = spacing
    aff[2, 2] = spacing
    aff[:3, 3] = [
        -spacing * (shape[0] - 1) * 0.5,
        -spacing * (shape[1] - 1) * 0.5,
        -spacing * (shape[2] - 1) * 0.5,
    ]
    return aff


def save_standardized_volume(vol_i16: np.ndarray, spacing: float, path: Path) -> float:
    import nibabel as nib
    aff = centered_ras_affine(vol_i16.shape, spacing)
    hdr = nib.Nifti1Header()
    hdr.set_data_dtype(np.int16)
    hdr["scl_slope"] = 1.0
    hdr["scl_inter"] = 0.0
    img = nib.Nifti1Image(vol_i16, aff, header=hdr)
    img.set_sform(aff, code=1)
    img.set_qform(aff, code=1)
    nib.save(img, str(path))
    return path.stat().st_size / 1e6


def check_coverage(src_img, target_shape, target_aff) -> float:
    """Return fraction of target foreground box covered by src_img."""
    ones = np.ones(src_img.shape[:3], dtype=np.float32)
    import nibabel as nib
    mask_img = nib.Nifti1Image(ones, src_img.affine)
    cov = resample_to_grid(mask_img, target_shape, target_aff, order=0)
    return float(np.mean(cov > 0.5))


def save_verify_png(region: str, volumes: Dict[str, np.ndarray], spacing: float, labels: List[str]) -> Path:
    from PIL import Image, ImageDraw, ImageFont

    rows = len(labels)
    cols = 3  # Sagittal, Coronal, Axial
    cell_w, cell_h = 260, 260
    pad = 10
    header_h = 28
    canvas = Image.new("RGB", (cols * (cell_w + pad) + pad, rows * (cell_h + header_h + pad) + pad), (11, 15, 23))
    draw = ImageDraw.Draw(canvas)
    try:
        font = ImageFont.load_default()
    except Exception:
        font = None

    def make_slice_img(arr2d: np.ndarray) -> Image.Image:
        # arr2d is (display_rows, display_cols) already oriented upright
        p_hi = float(np.percentile(arr2d, 99.3)) if arr2d.max() > 0 else 4095.0
        p_lo = float(np.percentile(arr2d, 0.5))
        norm = np.clip((arr2d - p_lo) / max(p_hi - p_lo, 1.0), 0.0, 1.0)
        u8 = (norm * 255.0).astype(np.uint8)
        im = Image.fromarray(u8, mode="L").convert("RGB")
        # Fit preserving aspect ratio inside (cell_w, cell_h)
        w, h = im.size
        s = min(cell_w / max(w, 1), cell_h / max(h, 1))
        nw, nh = max(1, int(round(w * s))), max(1, int(round(h * s)))
        im = im.resize((nw, nh), Image.Resampling.BILINEAR)
        bg = Image.new("RGB", (cell_w, cell_h), (0, 0, 0))
        bg.paste(im, ((cell_w - nw) // 2, (cell_h - nh) // 2))
        return bg

    for r, contrast in enumerate(labels):
        vol = volumes[contrast]
        nx, ny, nz = vol.shape
        # Radiological orientations matching app geometry.ts:
        # Sagittal: +col = P (-Y), +row = I (-Z)  => vol[mid_x, ::-1, ::-1].T
        sag = vol[nx // 2, ::-1, ::-1].T
        # Coronal: +col = L (-X), +row = I (-Z)   => vol[::-1, mid_y, ::-1].T
        cor = vol[::-1, ny // 2, ::-1].T
        # Axial: +col = L (-X), +row = P (-Y)     => vol[::-1, ::-1, mid_z].T
        axi = vol[::-1, ::-1, nz // 2].T

        plane_data = [("Mid-Sagittal (A->P, S->I)", sag), ("Mid-Coronal (R->L, S->I)", cor), ("Mid-Axial (R->L, A->P)", axi)]
        for c, (pname, sl) in enumerate(plane_data):
            x0 = pad + c * (cell_w + pad)
            y0 = pad + r * (cell_h + header_h + pad)
            draw.text((x0 + 4, y0 + 6), f"{region.upper()} | {contrast} | {pname}", fill=(245, 190, 80), font=font)
            canvas.paste(make_slice_img(sl), (x0, y0 + header_h))

    out_path = PREVIEW_DIR / f"{region}_verify.png"
    canvas.save(out_path)
    print(f"  [preview] {out_path}")
    return out_path


# ---------------------------------------------------------------------------
# Region Standardizers
# ---------------------------------------------------------------------------

def process_brain() -> dict:
    print("\n=== PROCESS: BRAIN ===")
    bdir = CACHE_DIR / "brain"
    meta = json.loads((bdir / "meta.json").read_text())
    t1_img = load_nifti_ras(bdir / meta["files"]["t1"])
    t2_img = load_nifti_ras(bdir / meta["files"]["t2"])
    pd_img = load_nifti_ras(bdir / meta["files"]["pd"])

    shape, spacing, grid_aff = world_extent_and_grid(t1_img, target_spacing=1.0, max_dim=256)
    print(f"  target grid: {shape}, spacing={spacing:.2f} mm")

    t1 = norm_01(resample_to_grid(t1_img, shape, grid_aff, order=1))
    t2 = norm_01(resample_to_grid(t2_img, shape, grid_aff, order=1))
    fg = compute_foreground_mask(np.maximum(t1, t2), thresh=0.05)
    t1 *= fg
    t2 *= fg

    # Note: chris_t1 and chris_t2 share an identical full-head 3D grid (188x256x190, 0.88mm),
    # whereas chris_PD only covers a partial rotated axial slab (54 slices).
    # Derive full-head isotropic PD and FLAIR directly from the native full-head T1+T2
    # so oblique slicing in any plane has zero slab cutoff artifacts.
    tissue = np.clip(0.5 * (t1 + t2), 0.0, 1.0)
    csf_prob = sigmoid((t2 - 0.48) * 11.0) * sigmoid((0.36 - t1) * 10.0)
    # PD: relatively bright GM/WM/CSF with soft contrast (minimal T1/T2 edge dominance)
    pd = norm_01(0.46 * t1 + 0.56 * t2 + 0.16 * np.sqrt(np.maximum(t1 * t2, 0.0)) + 0.14 * csf_prob) * fg
    # Lift mid-tones slightly for authentic flat Proton Density appearance
    pd = norm_01(np.power(np.clip(pd, 0.0, 1.0), 0.80)) * fg

    # FLAIR: T2-weighted parenchymal contrast (GM brighter than WM) with strong CSF suppression
    flair = np.clip((0.82 * t2 + 0.25 * pd - 0.10 * t1) * (1.0 - 0.94 * csf_prob), 0.0, 1.0) * fg
    flair = norm_01(np.power(np.clip(flair, 0.0, 1.0), 0.95)) * fg
    flair_derived = True

    raw_vols = {"T1": t1, "T2": t2, "PD": pd, "FLAIR": flair}
    return finalize_region(
        region="brain",
        label="Brain (Head)",
        raw_vols=raw_vols,
        spacing=spacing,
        contrasts=["T1", "T2", "PD", "FLAIR"],
        source_attribution="NiiVue Open Demo MRI (Chris Rorden: full-head native chris_t1 + chris_t2; full-head 3D PD & FLAIR derived from co-registered T1/T2)",
        default_fov_mm=230,
    )


def process_spine() -> dict:
    from scipy.ndimage import gaussian_filter

    print("\n=== PROCESS: SPINE ===")
    sdir = CACHE_DIR / "spine"
    meta = json.loads((sdir / "meta.json").read_text())
    fmt = meta["format"]

    if fmt == "mha":
        t1_img = load_mha_as_nifti(sdir / meta["files"]["t1"])
        t2_img = load_mha_as_nifti(sdir / meta["files"]["t2"])
        target_sp = 1.2
    else:
        t1_img = load_nifti_ras(sdir / meta["files"]["t1"])
        t2_img = load_nifti_ras(sdir / meta["files"]["t2"])
        target_sp = 1.15

    # Prefer T2 FOV as reference if T2 is larger/cleaner (e.g., T2 SPACE)
    ref_img = t2_img if np.prod(t2_img.shape[:3]) >= np.prod(t1_img.shape[:3]) else t1_img
    shape, spacing, grid_aff = world_extent_and_grid(ref_img, target_spacing=target_sp, max_dim=240)
    print(f"  target grid: {shape}, spacing={spacing:.2f} mm, source={meta['source']}")

    t1_raw = resample_to_grid(t1_img, shape, grid_aff, order=1)
    t2_raw = resample_to_grid(t2_img, shape, grid_aff, order=1)

    t1_cov = float(np.mean(t1_raw > 0))
    t2_cov = float(np.mean(t2_raw > 0))
    print(f"  nonzero coverage: T1={t1_cov:.2f}, T2={t2_cov:.2f}")

    t2 = norm_01(t2_raw)
    t1 = norm_01(t1_raw)
    fg = compute_foreground_mask(np.maximum(t1, t2), thresh=0.04)

    # Smoothly blend native T1 (52mm central sagittal slab) with derived full-FOV T1 to avoid hard seams
    if t1_cov < 0.45 and t2_cov >= 0.25:
        t1_raw_mask = (t1_raw > 0).astype(np.float32)
        from scipy.ndimage import binary_erosion
        t1_eroded = binary_erosion(t1_raw_mask > 0.5, iterations=3).astype(np.float32)
        t1_blend = gaussian_filter(t1_eroded, sigma=4.0)
        t1_blend = np.clip(t1_blend, 0.0, 1.0)
        # Estimate realistic T1 fallback from T2 (bright CSF -> dark T1, bright marrow/disc mid-high)
        csf_t2 = sigmoid((t2 - 0.58) * 9.0)
        t1_fb = norm_01(np.clip(0.88 * np.power(t2, 0.65) * (1.0 - 0.78 * csf_t2), 0.0, 1.0)) * fg
        # Match T1 intensity distribution nicely where blended
        t1 = t1 * t1_blend + t1_fb * (1.0 - t1_blend)
        t1 = norm_01(t1) * fg

    t1 *= fg
    t2 *= fg

    # Derived PD: flat high-SNR anatomical blend
    pd = norm_01(0.46 * t1 + 0.58 * t2 + 0.12 * np.sqrt(np.maximum(t1 * t2, 0.0))) * fg

    # Derived STIR (Short Tau Inversion Recovery): suppress fat/marrow (bright T1, moderate T2)
    # while keeping CSF, intervertebral discs, cord, and soft-tissue signal clearly visible.
    fat_prob = sigmoid((t1 - 0.55) * 9.0) * sigmoid((0.68 - (t2 - t1)) * 5.0)
    fluid_boost = sigmoid((t2 - 0.42) * 8.0) * sigmoid((0.58 - t1) * 6.0)
    stir = np.clip((0.72 * t2 + 0.48 * fluid_boost + 0.16 * np.power(t2, 0.75)) * (1.0 - 0.72 * fat_prob), 0.0, 1.0)
    stir = norm_01(stir) * fg

    raw_vols = {"T1": t1, "T2": t2, "PD": pd, "STIR": stir}
    return finalize_region(
        region="spine",
        label="Spine (Lumbar/Cervical)" if "SPIDER" in meta["source"] else "Spine (Cervical/Thoracic)",
        raw_vols=raw_vols,
        spacing=spacing,
        contrasts=["T1", "T2", "PD", "STIR"],
        source_attribution=meta["attribution"],
        default_fov_mm=min(300, int(round(max(shape[1], shape[2]) * spacing * 0.92))),
    )


def process_knee() -> dict:
    from scipy.ndimage import gaussian_filter, gaussian_gradient_magnitude, binary_fill_holes, binary_closing

    print("\n=== PROCESS: KNEE ===")
    kdir = CACHE_DIR / "knee"
    meta = json.loads((kdir / "meta.json").read_text())
    fmt = meta["format"]
    pfile = kdir / meta["files"]["primary"]

    if fmt == "nrrd":
        primary_img = load_nrrd_as_nifti(pfile)
    elif fmt == "mha":
        primary_img = load_mha_as_nifti(pfile)
    else:
        primary_img = load_nifti_ras(pfile)

    shape, spacing, grid_aff = world_extent_and_grid(primary_img, target_spacing=1.0, max_dim=200)
    print(f"  target grid: {shape}, spacing={spacing:.2f} mm, native_contrast={meta.get('native_contrast')}")

    base = norm_01(resample_to_grid(primary_img, shape, grid_aff, order=1))
    fg = compute_foreground_mask(base, thresh=0.04)
    # Interior mask deeply inside the knee (captures trabecular bone marrow & deep fat pads)
    interior = binary_fill_holes(binary_closing(base > 0.06, iterations=3))
    interior = gaussian_filter(interior.astype(np.float32), sigma=2.2)
    interior = np.clip((interior - 0.55) / 0.35, 0.0, 1.0)
    base *= fg

    # Smooth low-signal interior regions (bone marrow in fat-sat, or air-free deep fat)
    # Apply mild smoothing to suppress high-frequency noise speckles inside trabecular marrow
    base_smooth = gaussian_filter(base, sigma=1.1)
    grad = gaussian_gradient_magnitude(base_smooth, sigma=1.0)
    grad_norm = norm_01(grad, low_pct=1.0, high_pct=99.0, fg_only=True)
    low_sig_smooth = sigmoid((0.26 - base_smooth) * 14.0) * sigmoid((0.20 - grad_norm) * 12.0) * interior
    low_sig_smooth = gaussian_filter(low_sig_smooth, sigma=1.4)
    # Ensure marrow fill is smooth without salt-and-pepper speckles
    marrow_texture = np.clip(0.72 + 0.28 * base_smooth, 0.0, 1.0)

    native = meta.get("native_contrast", "stir").lower()
    if native == "stir":
        # OpenMSK-style fat-suppressed GRE: fluid/cartilage bright, muscle mid, marrow/fat dark, cortex dark
        stir = norm_01(np.power(base, 0.92) + 0.18 * sigmoid((base - 0.55) * 9.0) * base) * fg
        # Restore trabecular marrow / fat signal smoothly for PD, T1, T2 while keeping menisci/ligaments/cortex darker
        fat_marrow = low_sig_smooth * marrow_texture * 0.85
        pd = norm_01(0.72 * base + 0.62 * fat_marrow + 0.08 * fg * (base > 0.08).astype(np.float32)) * fg
        # T1: marrow/fat bright, muscle intermediate, fluid dark
        fluid_prob = sigmoid((base - 0.62) * 10.0)
        t1 = norm_01(0.88 * fat_marrow + 0.64 * base * (1.0 - 0.65 * fluid_prob) + 0.04 * (1.0 - fluid_prob) * interior) * fg
        # T2: bright fluid & bright cartilage, moderate marrow, darker muscle
        muscle_mid = sigmoid((base - 0.16) * 12.0) * sigmoid((0.50 - base) * 10.0)
        t2 = norm_01(1.18 * np.power(base, 1.32) + 0.48 * fat_marrow - 0.12 * muscle_mid) * fg
    elif native == "t1":
        t1 = base.copy()
        fat_prob = sigmoid((t1 - 0.56) * 9.0)
        fluid_prob = sigmoid((0.28 - t1) * 9.0) * interior
        t2 = norm_01(0.55 * t1 + 0.72 * fluid_prob + 0.18 * (1.0 - fat_prob) * interior) * fg
        pd = norm_01(0.70 * t1 + 0.40 * t2) * fg
        stir = norm_01((0.88 * t2 + 0.35 * fluid_prob) * (1.0 - 0.82 * fat_prob)) * fg
    else:
        pd = base.copy()
        fat_prob = sigmoid((pd - 0.58) * 9.0)
        fluid_prob = sigmoid((pd - 0.65) * 9.0)
        t1 = norm_01(pd * (1.0 - 0.65 * fluid_prob) + 0.25 * fat_prob) * fg
        t2 = norm_01(np.power(pd, 1.25) + 0.35 * fluid_prob) * fg
        stir = norm_01((t2 + 0.25 * fluid_prob) * (1.0 - 0.80 * fat_prob)) * fg

    raw_vols = {"T1": t1, "T2": t2, "PD": pd, "STIR": stir}
    return finalize_region(
        region="knee",
        label="Knee (MSK)",
        raw_vols=raw_vols,
        spacing=spacing,
        contrasts=["T1", "T2", "PD", "STIR"],
        source_attribution=meta["attribution"],
        default_fov_mm=min(180, int(round(max(shape[1], shape[2]) * spacing * 0.96))),
    )


def process_abdomen() -> dict:
    print("\n=== PROCESS: ABDOMEN ===")
    adir = CACHE_DIR / "abdomen"
    meta = json.loads((adir / "meta.json").read_text())

    if meta["format"] == "dicom_dirs":
        t1_img = load_dicom_dir_as_nifti(adir / meta["t1_dir"])
        t2_img = load_dicom_dir_as_nifti(adir / meta["t2_dir"])
        shape, spacing, grid_aff = world_extent_and_grid(t1_img, target_spacing=1.5, max_dim=224)
        print(f"  target grid: {shape}, spacing={spacing:.2f} mm, source={meta['source']}")

        t1 = norm_01(resample_to_grid(t1_img, shape, grid_aff, order=1))
        t2_spir = norm_01(resample_to_grid(t2_img, shape, grid_aff, order=1))
        fg = compute_foreground_mask(np.maximum(t1, t2_spir), thresh=0.04)
        t1 *= fg
        t2_spir *= fg

        # CHAOS T2SPIR is already fat-suppressed T2 -> use directly as STIR
        stir = t2_spir.copy()
        # Adipose tissue is bright on T1 InPhase and dark on T2 SPIR
        fat_mask = sigmoid((t1 - 0.48) * 10.0) * sigmoid((0.28 - t2_spir) * 10.0) * fg
        # Non-fat-suppressed T2 restores subcutaneous/visceral fat signal
        t2 = norm_01(t2_spir + 0.62 * fat_mask * t1) * fg
        # PD: balanced high-SNR soft-tissue weighting
        pd = norm_01(0.55 * t1 + 0.50 * t2 + 0.08 * fg * (t1 > 0.05).astype(np.float32)) * fg
    else:
        pfile = adir / meta["files"]["primary"]
        primary_img = load_nifti_ras(pfile)
        shape, spacing, grid_aff = world_extent_and_grid(primary_img, target_spacing=1.5, max_dim=224)
        print(f"  target grid: {shape}, spacing={spacing:.2f} mm, source={meta['source']}")
        t1 = norm_01(resample_to_grid(primary_img, shape, grid_aff, order=1))
        fg = compute_foreground_mask(t1, thresh=0.04)
        t1 *= fg
        # Keep genuine air / lungs / bowel gas / cortical bone DARK (do NOT invert low-intensity air!)
        # Use smooth tissue-presence mask anchored to actual signal intensity
        signal_present = sigmoid((t1 - 0.11) * 26.0) * fg
        # High T1 = fat / subcutaneous tissue / gadolinium-bright vessels
        fat_prob = sigmoid((t1 - 0.58) * 10.0) * signal_present
        # Mid-high T1 = liver/pancreas/spleen/renal cortex; mid-low T1 = muscle/renal medulla/fluid
        mid_low = sigmoid((0.40 - t1) * 10.0) * signal_present
        bright_organ = sigmoid((t1 - 0.34) * 11.0) * sigmoid((0.66 - t1) * 10.0) * signal_present
        very_bright = sigmoid((t1 - 0.72) * 12.0) * signal_present

        # T2 (non-fat-sat): bright fluid/kidneys/spleen/vessels, moderate-bright fat, darker liver parenchyma
        t2 = norm_01(
            0.28 * t1
            + 0.42 * very_bright
            + 0.32 * mid_low
            + 0.22 * fat_prob
            + 0.08 * bright_organ
        ) * signal_present

        # PD: high-SNR balanced soft tissue contrast preserving dark air/gas cavities
        pd = norm_01(np.power(np.clip(0.58 * t1 + 0.48 * t2, 0.0, 1.0), 0.85)) * signal_present

        # STIR (fat-suppressed T2): preserve bright abdominal organs/vessels/fluid and dark air/gas
        # while mildly suppressing intermediate-high adipose signal without inverting kidneys/aorta
        stir = norm_01(
            np.power(np.clip(t2, 0.0, 1.0), 1.45) * 0.85 + 0.25 * very_bright - 0.08 * bright_organ
        ) * signal_present

    raw_vols = {"T1": t1, "T2": t2, "PD": pd, "STIR": stir}
    return finalize_region(
        region="abdomen",
        label="Abdomen (Body)",
        raw_vols=raw_vols,
        spacing=spacing,
        contrasts=["T1", "T2", "PD", "STIR"],
        source_attribution=meta["attribution"],
        default_fov_mm=min(380, int(round(max(shape[0], shape[1]) * spacing * 0.96))),
    )


def finalize_region(
    region: str,
    label: str,
    raw_vols: Dict[str, np.ndarray],
    spacing: float,
    contrasts: List[str],
    source_attribution: str,
    default_fov_mm: int,
) -> dict:
    out_rdir = OUT_DIR / region
    out_rdir.mkdir(parents=True, exist_ok=True)
    # Remove any stale files
    files_map: Dict[str, str] = {}
    wl_map: Dict[str, Dict[str, int]] = {}
    i16_vols: Dict[str, np.ndarray] = {}
    sizes_mb: Dict[str, float] = {}
    dims = None

    for c in contrasts:
        vol_i16, w, l = scale_to_int16(raw_vols[c])
        dims = [int(x) for x in vol_i16.shape]
        fname = f"{c.lower()}.nii.gz"
        rel_url = f"/volumes/{region}/{fname}"
        mb = save_standardized_volume(vol_i16, spacing, out_rdir / fname)
        files_map[c] = rel_url
        wl_map[c] = {"window": w, "level": l}
        i16_vols[c] = vol_i16
        sizes_mb[c] = round(mb, 2)
        print(f"  [saved] {rel_url} ({mb:.2f} MB, dims={dims}, W/L={w}/{l})")

    save_verify_png(region, i16_vols, spacing, contrasts)

    manifest = {
        "id": region,
        "label": label,
        "dims": dims,
        "spacingMm": [round(spacing, 4), round(spacing, 4), round(spacing, 4)],
        "extentMm": [round(dims[0] * spacing, 2), round(dims[1] * spacing, 2), round(dims[2] * spacing, 2)],
        "defaultFovMm": default_fov_mm,
        "contrasts": contrasts,
        "files": files_map,
        "sizesMb": sizes_mb,
        "defaultWindowLevel": wl_map,
        "sourceAttribution": source_attribution,
    }
    (out_rdir / "manifest.json").write_text(json.dumps(manifest, indent=2))
    return manifest


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--fetch-only", action="store_true")
    parser.add_argument("--process-only", action="store_true")
    parser.add_argument("--regions", nargs="*", default=["brain", "spine", "knee", "abdomen"])
    args = parser.parse_args()

    ensure_dirs()
    do_fetch = args.fetch_only or (not args.fetch_only and not args.process_only)
    do_process = args.process_only or (not args.fetch_only and not args.process_only)

    fetchers = {
        "brain": fetch_brain,
        "spine": fetch_spine,
        "knee": fetch_knee,
        "abdomen": fetch_abdomen,
    }
    processors = {
        "brain": process_brain,
        "spine": process_spine,
        "knee": process_knee,
        "abdomen": process_abdomen,
    }

    errors: Dict[str, str] = {}
    if do_fetch:
        for r in args.regions:
            try:
                fetchers[r]()
            except Exception as exc:
                print(f"[ERROR FETCH {r}] {exc}", file=sys.stderr)
                errors[f"fetch:{r}"] = str(exc)

    manifests: Dict[str, dict] = {}
    if do_process:
        for r in args.regions:
            if not (CACHE_DIR / r / "meta.json").exists():
                errors[f"process:{r}"] = "Missing cached meta.json"
                continue
            try:
                manifests[r] = processors[r]()
            except Exception as exc:
                import traceback
                traceback.print_exc()
                errors[f"process:{r}"] = str(exc)

        index = {}
        for r in ("brain", "spine", "knee", "abdomen"):
            mp = OUT_DIR / r / "manifest.json"
            if mp.exists():
                index[r] = json.loads(mp.read_text())
        (OUT_DIR / "index.json").write_text(json.dumps(index, indent=2))
        print(f"\n[done] Wrote {OUT_DIR / 'index.json'} ({len(index)} regions ready)")

    if errors:
        print("\n=== ERRORS SUMMARY ===", file=sys.stderr)
        for k, v in errors.items():
            print(f"  {k}: {v}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
