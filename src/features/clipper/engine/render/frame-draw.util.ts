import { drawImageRegion, evenInt } from "../../lib/media/video-draw.util";
import {
  FrameCanvasCache,
  resetContext,
  type FrameEffectSize,
} from "../../lib/media/video-frame-effect.util";
import type { ClipperFormatDef } from "../../shared/formats.util";
import { canonicalFormatDims } from "../../shared/formats.util";
import type { ClipperResolutionCap, ClipperSettings } from "../../settings/settings.util";
import type { ClipperFrameContext } from "../types/render.types";
import { drawClipperBranding } from "./branding-draw.util";
import { drawClipperCaptions } from "./canvas-draw.util";
import { resolveClipperFrameGeometry } from "./frame-geometry.util";
import { drawClipperPartBadge } from "./parts-overlay-draw.util";

function applyResolutionCap(
  dims: FrameEffectSize,
  cap: ClipperResolutionCap,
): FrameEffectSize {
  if (cap === "source") return dims;
  const targetShort = cap === "1080p" ? 1080 : 720;
  const currentShort = Math.min(dims.width, dims.height);
  if (currentShort <= targetShort) return dims;
  const scale = targetShort / currentShort;
  return { width: evenInt(dims.width * scale), height: evenInt(dims.height * scale) };
}

export function resolveClipperOutputSize(
  formatDef: ClipperFormatDef,
  resolutionCap: ClipperResolutionCap,
): FrameEffectSize {
  return applyResolutionCap(canonicalFormatDims(formatDef), resolutionCap);
}

export function formatNeedsFaceTracking(formatDef: ClipperFormatDef, settings: ClipperSettings): boolean {
  void settings;
  return formatDef.mode === "crop";
}

/** Full per-frame draw: crop/collage framing + captions + branding. Shared by the live preview and the final render. */
export function drawClipperFrame(
  formatDef: ClipperFormatDef,
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  frame: CanvasImageSource,
  source: FrameEffectSize,
  output: FrameEffectSize,
  t: number,
  render: ClipperFrameContext,
): void {
  const geometry = resolveClipperFrameGeometry(formatDef, source, output, t, render);
  ctx.fillStyle = "#000000";
  ctx.fillRect(0, 0, output.width, output.height);
  for (const panel of geometry.panels) {
    const { source: crop, destination } = panel;
    drawImageRegion(ctx, frame, crop.sx, crop.sy, crop.sw, crop.sh, destination.x, destination.y, destination.width, destination.height);
  }

  const partNumber = render.settings.partsOverlay.enabled ? render.partNumber : undefined;
  const captionBounds = drawClipperCaptions(ctx, output, t, render, partNumber != null);
  const brandingBounds = drawClipperBranding(ctx, output, render.settings.branding);
  if (partNumber != null) {
    drawClipperPartBadge(ctx, output, render.settings.partsOverlay, partNumber, brandingBounds, captionBounds);
  }
}

/** Draws one preview frame onto a display canvas at a fixed height. */
export function drawClipperPreviewFrame(
  canvas: HTMLCanvasElement,
  frame: CanvasImageSource,
  source: FrameEffectSize,
  formatDef: ClipperFormatDef,
  render: ClipperFrameContext,
  timestampSec: number,
  displayHeight: number,
  cache: FrameCanvasCache,
): void {
  const canonicalOutput = resolveClipperOutputSize(formatDef, render.settings.formats.resolutionCap);
  const scale = displayHeight / canonicalOutput.height;
  const displayW = Math.round(canonicalOutput.width * scale);
  const displayH = displayHeight;
  const output = { width: displayW, height: displayH };

  if (canvas.width !== displayW) canvas.width = displayW;
  if (canvas.height !== displayH) canvas.height = displayH;

  const ctx = cache.get(displayW, displayH);
  ctx.save();
  resetContext(ctx, displayW, displayH);
  try {
    drawClipperFrame(formatDef, ctx, frame, source, output, timestampSec, render);
  } finally {
    ctx.restore();
  }

  const displayCtx = canvas.getContext("2d", { desynchronized: true });
  if (!displayCtx) return;
  displayCtx.drawImage(ctx.canvas, 0, 0, displayW, displayH);
}
