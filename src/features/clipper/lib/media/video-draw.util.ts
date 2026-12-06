/** Canvas 2D helpers shared by frame-baking video tools. */

export interface VideoSize {
  width: number;
  height: number;
}

let sourceRectBroken: boolean | null = null;

/**
 * WebKit (Safari / WKWebView) ignores the source rectangle of a 9-argument
 * `drawImage` when the image is a `VideoFrame` and draws the whole frame,
 * squashing every crop. Probed once with a 4×2 red|blue frame.
 */
export function videoFrameSourceRectBroken(): boolean {
  if (sourceRectBroken !== null) return sourceRectBroken;
  sourceRectBroken = false;
  if (typeof VideoFrame === "undefined" || typeof OffscreenCanvas === "undefined") return false;
  let frame: VideoFrame | null = null;
  try {
    const rgba = new Uint8Array(4 * 2 * 4);
    for (let i = 0; i < 8; i++) rgba.set((i % 4) < 2 ? [255, 0, 0, 255] : [0, 0, 255, 255], i * 4);
    frame = new VideoFrame(rgba, { format: "RGBA", codedWidth: 4, codedHeight: 2, timestamp: 0 });
    const ctx = new OffscreenCanvas(1, 1).getContext("2d");
    if (ctx) {
      ctx.drawImage(frame, 2, 0, 2, 2, 0, 0, 1, 1);
      const [red, , blue] = ctx.getImageData(0, 0, 1, 1).data;
      sourceRectBroken = !(blue! > 200 && red! < 50);
    }
  } catch {
    sourceRectBroken = false;
  } finally {
    frame?.close();
  }
  return sourceRectBroken;
}

/**
 * `ctx.drawImage(image, sx, sy, sw, sh, dx, dy, dw, dh)` that also crops `VideoFrame`s in
 * WebKit: there the whole frame is drawn scaled so the source rect lands on the destination,
 * clipped to it (measured faster than staging through a canvas or ImageBitmap).
 */
export function drawImageRegion(
  ctx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D,
  image: CanvasImageSource,
  sx: number, sy: number, sw: number, sh: number,
  dx: number, dy: number, dw: number, dh: number,
): void {
  if (typeof VideoFrame === "undefined" || !(image instanceof VideoFrame) || !videoFrameSourceRectBroken()) {
    ctx.drawImage(image, sx, sy, sw, sh, dx, dy, dw, dh);
    return;
  }
  const scaleX = dw / sw;
  const scaleY = dh / sh;
  ctx.save();
  ctx.beginPath();
  ctx.rect(dx, dy, dw, dh);
  ctx.clip();
  ctx.drawImage(image, dx - sx * scaleX, dy - sy * scaleY, image.displayWidth * scaleX, image.displayHeight * scaleY);
  ctx.restore();
}

export function evenInt(value: number): number {
  return Math.max(2, Math.round(value / 2) * 2);
}

export const ASPECT_PRESETS: { id: string; label: string; ratio: number }[] = [
  { id: "16-9", label: "16:9", ratio: 16 / 9 },
  { id: "9-16", label: "9:16", ratio: 9 / 16 },
  { id: "1-1", label: "1:1", ratio: 1 },
  { id: "4-5", label: "4:5", ratio: 4 / 5 },
];

export function aspectRatioFromId(id: string): number {
  return ASPECT_PRESETS.find((preset) => preset.id === id)?.ratio ?? 16 / 9;
}

/** Output dimensions for crop (cover) or pad (contain / letterbox) to a target aspect. */
export function outputSizeForAspect(
  source: VideoSize,
  targetRatio: number,
  mode: "crop" | "pad",
): VideoSize {
  const srcRatio = source.width / source.height;

  if (mode === "crop") {
    if (srcRatio > targetRatio) {
      return { width: evenInt(source.height * targetRatio), height: evenInt(source.height) };
    }
    return { width: evenInt(source.width), height: evenInt(source.width / targetRatio) };
  }

  if (srcRatio > targetRatio) {
    return { width: evenInt(source.width), height: evenInt(source.width / targetRatio) };
  }
  return { width: evenInt(source.height * targetRatio), height: evenInt(source.height) };
}

export function drawFrameCover(
  ctx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D,
  frame: CanvasImageSource,
  dx: number,
  dy: number,
  dw: number,
  dh: number,
  imgW: number,
  imgH: number,
): void {
  const imgRatio = imgW / imgH;
  const targetRatio = dw / dh;

  let sx = 0;
  let sy = 0;
  let sw = imgW;
  let sh = imgH;

  if (imgRatio > targetRatio) {
    sw = imgH * targetRatio;
    sx = (imgW - sw) / 2;
  } else {
    sh = imgW / targetRatio;
    sy = (imgH - sh) / 2;
  }

  drawImageRegion(ctx, frame, sx, sy, sw, sh, dx, dy, dw, dh);
}

export function roundRectPath(
  ctx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
): void {
  const r = Math.min(radius, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.arcTo(x + w, y, x + w, y + r, r);
  ctx.lineTo(x + w, y + h - r);
  ctx.arcTo(x + w, y + h, x + w - r, y + h, r);
  ctx.lineTo(x + r, y + h);
  ctx.arcTo(x, y + h, x, y + h - r, r);
  ctx.lineTo(x, y + r);
  ctx.arcTo(x, y, x + r, y, r);
  ctx.closePath();
}

export interface SplitCropRect {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
}

/** Draws a top/bottom split frame with an optional center divider. */
export function drawVerticalSplitFrame(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  frame: CanvasImageSource,
  output: VideoSize,
  topCrop: SplitCropRect,
  bottomCrop: SplitCropRect,
  dividerPx = 0,
): void {
  ctx.fillStyle = "#000000";
  ctx.fillRect(0, 0, output.width, output.height);
  const topHeight = evenInt(output.height / 2);
  const bottomHeight = output.height - topHeight;
  drawImageRegion(ctx, frame, topCrop.sx, topCrop.sy, topCrop.sw, topCrop.sh, 0, 0, output.width, topHeight);
  drawImageRegion(
    ctx,
    frame,
    bottomCrop.sx,
    bottomCrop.sy,
    bottomCrop.sw,
    bottomCrop.sh,
    0,
    topHeight,
    output.width,
    bottomHeight,
  );
  if (dividerPx > 0) {
    ctx.fillStyle = "rgba(0,0,0,0.85)";
    ctx.fillRect(0, topHeight - dividerPx / 2, output.width, dividerPx);
  }
}

/**
 * Renders a full-frame editorial three-up. Portrait keeps the primary panel
 * above two secondaries; square and landscape place it left of a stacked pair.
 */
export function drawPrimaryPlusTwoFrame(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  frame: CanvasImageSource,
  output: VideoSize,
  primaryCrop: SplitCropRect,
  secondaryOneCrop: SplitCropRect,
  secondaryTwoCrop: SplitCropRect,
  dividerPx = 0,
): void {
  ctx.fillStyle = "#000000";
  ctx.fillRect(0, 0, output.width, output.height);
  if (output.width / output.height < 1) {
    const primaryHeight = evenInt(output.height / 2);
    const lowerHeight = output.height - primaryHeight;
    const leftWidth = evenInt(output.width / 2);
    const rightWidth = output.width - leftWidth;
    drawImageRegion(ctx, frame, primaryCrop.sx, primaryCrop.sy, primaryCrop.sw, primaryCrop.sh, 0, 0, output.width, primaryHeight);
    drawImageRegion(ctx, frame, secondaryOneCrop.sx, secondaryOneCrop.sy, secondaryOneCrop.sw, secondaryOneCrop.sh, 0, primaryHeight, leftWidth, lowerHeight);
    drawImageRegion(ctx, frame, secondaryTwoCrop.sx, secondaryTwoCrop.sy, secondaryTwoCrop.sw, secondaryTwoCrop.sh, leftWidth, primaryHeight, rightWidth, lowerHeight);
    if (dividerPx > 0) {
      ctx.fillStyle = "rgba(0,0,0,0.85)";
      ctx.fillRect(0, primaryHeight - dividerPx / 2, output.width, dividerPx);
      ctx.fillRect(leftWidth - dividerPx / 2, primaryHeight, dividerPx, lowerHeight);
    }
    return;
  }
  const primaryWidth = evenInt(output.width * 0.6);
  const secondaryWidth = output.width - primaryWidth;
  const upperHeight = evenInt(output.height / 2);
  const lowerHeight = output.height - upperHeight;
  drawImageRegion(ctx, frame, primaryCrop.sx, primaryCrop.sy, primaryCrop.sw, primaryCrop.sh, 0, 0, primaryWidth, output.height);
  drawImageRegion(ctx, frame, secondaryOneCrop.sx, secondaryOneCrop.sy, secondaryOneCrop.sw, secondaryOneCrop.sh, primaryWidth, 0, secondaryWidth, upperHeight);
  drawImageRegion(ctx, frame, secondaryTwoCrop.sx, secondaryTwoCrop.sy, secondaryTwoCrop.sw, secondaryTwoCrop.sh, primaryWidth, upperHeight, secondaryWidth, lowerHeight);
  if (dividerPx > 0) {
    ctx.fillStyle = "rgba(0,0,0,0.85)";
    ctx.fillRect(primaryWidth - dividerPx / 2, 0, dividerPx, output.height);
    ctx.fillRect(primaryWidth, upperHeight - dividerPx / 2, secondaryWidth, dividerPx);
  }
}
