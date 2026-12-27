# K-Space Studio

Clinical MRI console and 3-plane oblique slice-planning simulator built with React, TypeScript, Vite, and real-time 3D Multi-Planar Reconstruction (MPR) on real human clinical 3D NIfTI volumes (**Brain**, **Cervical / Thoracic / Lumbar Spine**, **Knee**, and **Abdomen**).

## Features
- **Welcome & Beta Access Control**: Login-gated console with administrator user management, temporary passwords, and mandatory first-login password selection backed by Supabase.
- **3-Plane Double-Oblique Slice Planning**: Drag, translate, and rotate slice stacks in world RAS millimeter coordinates across 3 interactive viewports with cross-reference lines, box view, and bottom-anchored phase-encoding arrows.
- **Adaptive Sequence Contrast & Artifacts**: Manually adjust `TR`, `TE`, `TI`, `ETL`, `Concatenations`, `FOV Read/Phase`, `Matrix`, `NEX`, `Slice Thickness/Gap`, and `Phase Oversampling` with instant MPR reslicing and a live trade-off readout (`Scan Time`, `Rel. SNR`, `Voxel Size`).
- **Save & Reopen Exams**: Export and reload full simulated exams as `.kspace` files.

## Local Development
```bash
npm install
npm run dev
```

## Build
```bash
npm run build
```
