import type { AcquiredSlice, AcquiredStack } from '../types/mri';

export interface RenderTransform {
  /** Screen X pixel coordinate corresponding to slice center (0, 0 mm) */
  cx: number;
  /** Screen Y pixel coordinate corresponding to slice center (0, 0 mm) */
  cy: number;
  /** Screen pixels per millimeter */
  pxPerMm: number;
  /** Draw rect width in CSS px */
  drawW: number;
  /** Draw rect height in CSS px */
  drawH: number;
}

/**
 * Compute uniform physical-aspect-ratio transform mapping slice world mm <-> viewport CSS px.
 */
export const computeRenderTransform = (
  viewW: number,
  viewH: number,
  slice: AcquiredSlice,
  zoom: number,
  panX: number,
  panY: number
): RenderTransform => {
  const fitScale = Math.min(viewW / Math.max(1, slice.widthMm), viewH / Math.max(1, slice.heightMm)) * 0.86;
  const pxPerMm = fitScale * zoom;
  const drawW = slice.widthMm * pxPerMm;
  const drawH = slice.heightMm * pxPerMm;
  return {
    cx: viewW * 0.5 + panX,
    cy: viewH * 0.5 + panY,
    pxPerMm,
    drawW,
    drawH,
  };
};

// Reusable offscreen canvas cache per call for crisp bilinear/bicubic upsampling
const offscreenCanvas =
  typeof document !== 'undefined' ? document.createElement('canvas') : null;

export const renderSliceToCanvas = (
  canvas: HTMLCanvasElement,
  slice: AcquiredSlice,
  viewW: number,
  viewH: number,
  windowWidth: number,
  windowLevel: number,
  zoom: number,
  panX: number,
  panY: number
): RenderTransform => {
  const dpr = typeof window !== 'undefined' ? Math.min(2, window.devicePixelRatio || 1) : 1;
  const targetW = Math.max(1, Math.round(viewW * dpr));
  const targetH = Math.max(1, Math.round(viewH * dpr));
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }

  const ctx = canvas.getContext('2d');
  const tf = computeRenderTransform(viewW, viewH, slice, zoom, panX, panY);
  if (!ctx || !offscreenCanvas) return tf;

  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#05070c';
  ctx.fillRect(0, 0, viewW, viewH);

  // Render raw slice pixels with Window/Level LUT onto offscreen canvas
  if (offscreenCanvas.width !== slice.width || offscreenCanvas.height !== slice.height) {
    offscreenCanvas.width = slice.width;
    offscreenCanvas.height = slice.height;
  }
  const octx = offscreenCanvas.getContext('2d');
  if (octx) {
    const imgData = octx.createImageData(slice.width, slice.height);
    const out = imgData.data;
    const src = slice.data;
    const w = Math.max(1, windowWidth);
    const low = windowLevel - w * 0.5;
    const invW = 255 / w;

    for (let i = 0; i < src.length; i++) {
      let g = (src[i] - low) * invW;
      if (g < 0) g = 0;
      else if (g > 255) g = 255;
      const gi = g | 0;
      const p = i * 4;
      out[p] = gi;
      out[p + 1] = gi;
      out[p + 2] = gi;
      out[p + 3] = 255;
    }
    octx.putImageData(imgData, 0, 0);

    // Smooth bilinear upsampling so low matrix sizes visibly soften fine detail (no blocky nearest neighbor)
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    const x0 = tf.cx - tf.drawW * 0.5;
    const y0 = tf.cy - tf.drawH * 0.5;
    ctx.drawImage(offscreenCanvas, x0, y0, tf.drawW, tf.drawH);

    // Subtle hairline border framing the true acquired FOV box
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.22)';
    ctx.lineWidth = 1;
    ctx.strokeRect(x0, y0, tf.drawW, tf.drawH);
  }
  ctx.restore();
  return tf;
};

const renderSliceToDataUrl = (
  slice: AcquiredSlice,
  windowWidth: number,
  windowLevel: number,
  metadataLines: string[]
): string => {
  const c = document.createElement('canvas');
  const aspect = slice.widthMm / Math.max(1, slice.heightMm);
  const baseH = 512;
  const cw = Math.round(aspect >= 1 ? baseH * aspect : baseH);
  const ch = Math.round(aspect >= 1 ? baseH : baseH / aspect);
  c.width = cw;
  c.height = ch;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, cw, ch);

  const tmp = document.createElement('canvas');
  tmp.width = slice.width;
  tmp.height = slice.height;
  const tctx = tmp.getContext('2d')!;
  const imgData = tctx.createImageData(slice.width, slice.height);
  const w = Math.max(1, windowWidth);
  const low = windowLevel - w * 0.5;
  const invW = 255 / w;
  for (let i = 0; i < slice.data.length; i++) {
    let g = (slice.data[i] - low) * invW;
    if (g < 0) g = 0;
    else if (g > 255) g = 255;
    const p = i * 4;
    imgData.data[p] = g | 0;
    imgData.data[p + 1] = g | 0;
    imgData.data[p + 2] = g | 0;
    imgData.data[p + 3] = 255;
  }
  tctx.putImageData(imgData, 0, 0);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(tmp, 0, 0, cw, ch);

  // Subtle corner annotation
  ctx.font = '12px monospace';
  ctx.fillStyle = 'rgba(248, 250, 252, 0.85)';
  metadataLines.forEach((line, idx) => {
    ctx.fillText(line, 10, 18 + idx * 15);
  });
  return c.toDataURL('image/png');
};

const triggerDownload = (dataUrl: string, filename: string) => {
  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
};

export const exportSingleSlicePng = (
  stack: AcquiredStack,
  sliceIndex: number,
  windowWidth: number,
  windowLevel: number
) => {
  const slice = stack.slices[sliceIndex];
  if (!slice) return;
  const p = stack.paramsSnapshot;
  const irStr = p.tiMs > 0 ? ` / TI ${p.tiMs}` : '';
  const url = renderSliceToDataUrl(slice, windowWidth, windowLevel, [
    `${stack.anatomy.toUpperCase()} | ${stack.sequenceName} | TR ${p.trMs} / TE ${p.teMs}${irStr}`,
    `Slice ${sliceIndex + 1}/${stack.slices.length} | FOV ${Math.round(slice.widthMm)}x${Math.round(slice.heightMm)}mm | ${stack.kpis.matrixRead}x${stack.kpis.matrixPhase}`,
    `THK ${p.geometry.sliceThickness}mm | ETL ${stack.kpis.etl} | NEX ${p.nex} | W/L ${Math.round(windowWidth)}/${Math.round(windowLevel)}`,
  ]);
  const safeName = stack.sequenceName.replace(/[^a-z0-9]+/gi, '_').toLowerCase();
  triggerDownload(url, `${stack.anatomy}_${safeName}_slice${String(sliceIndex + 1).padStart(2, '0')}.png`);
};

export const exportMontagePng = (
  stack: AcquiredStack,
  windowWidth: number,
  windowLevel: number
) => {
  const n = stack.slices.length;
  if (n === 0) return;
  const cols = Math.ceil(Math.sqrt(n));
  const rows = Math.ceil(n / cols);
  const tile = 220;
  const c = document.createElement('canvas');
  c.width = cols * tile;
  c.height = rows * tile + 32;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#070a10';
  ctx.fillRect(0, 0, c.width, c.height);

  ctx.fillStyle = '#f59e0b';
  ctx.font = 'bold 14px monospace';
  const p = stack.paramsSnapshot;
  const irStr = p.tiMs > 0 ? `/TI${p.tiMs}` : '';
  ctx.fillText(
    `${stack.anatomy.toUpperCase()}  |  ${stack.sequenceName}  |  TR${p.trMs}/TE${p.teMs}${irStr}  |  ${stack.kpis.matrixRead}x${stack.kpis.matrixPhase}  |  ${stack.kpis.scanTimeFormatted}  |  ${n} slices`,
    12,
    21
  );

  const tmp = document.createElement('canvas');
  const w = Math.max(1, windowWidth);
  const low = windowLevel - w * 0.5;
  const invW = 255 / w;

  stack.slices.forEach((slice, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const x0 = col * tile;
    const y0 = 32 + row * tile;

    if (tmp.width !== slice.width || tmp.height !== slice.height) {
      tmp.width = slice.width;
      tmp.height = slice.height;
    }
    const tctx = tmp.getContext('2d')!;
    const imgData = tctx.createImageData(slice.width, slice.height);
    for (let i = 0; i < slice.data.length; i++) {
      let g = (slice.data[i] - low) * invW;
      if (g < 0) g = 0;
      else if (g > 255) g = 255;
      const p = i * 4;
      imgData.data[p] = g | 0;
      imgData.data[p + 1] = g | 0;
      imgData.data[p + 2] = g | 0;
      imgData.data[p + 3] = 255;
    }
    tctx.putImageData(imgData, 0, 0);

    const scale = Math.min((tile - 6) / slice.widthMm, (tile - 6) / slice.heightMm);
    const dw = slice.widthMm * scale;
    const dh = slice.heightMm * scale;
    ctx.drawImage(tmp, x0 + (tile - dw) * 0.5, y0 + (tile - dh) * 0.5, dw, dh);
    ctx.strokeStyle = '#1f2937';
    ctx.strokeRect(x0, y0, tile, tile);
    ctx.fillStyle = 'rgba(226, 232, 240, 0.85)';
    ctx.font = '11px monospace';
    ctx.fillText(`#${idx + 1}`, x0 + 6, y0 + 15);
  });

  const safeName = stack.sequenceName.replace(/[^a-z0-9]+/gi, '_').toLowerCase();
  triggerDownload(c.toDataURL('image/png'), `${stack.anatomy}_${safeName}_montage.png`);
};
