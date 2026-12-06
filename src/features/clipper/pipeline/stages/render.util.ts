import { CLIPPER_FORMAT_DEFS, type ClipperFormatDef } from "../../shared/formats.util";
import type { ClipperFormatResult } from "../../shared/state.util";
import { resolveClipperOutputSize } from "../../engine/render/frame-draw.util";
import { renderClipperFormats, type ClipperClipWindow, type ClipperFormatRenderOutcome } from "../../engine/render/index";
import type { RenderClipperResult } from "../../engine/render/index";
import type { ClipperFrameContext } from "../../engine/render/index";
import { isTauri } from "../../../../shared/utils/platform.util";
import { clipperTimer } from "../../shared/logger.util";
import type { PipelineReporter } from "../reporter.util";
import type { ClipperSession } from "../session.util";
import { findClipByIndex, type ClipperGeneratedClip } from "../../engine/segmentation";
import {
  buildClipperExportFileName,
  createClipperExportId,
  createClipperExportSink,
} from "../../persistence/export-files.util";
import { ClipperExportRegistrationError, persistClipperExport } from "../../persistence/clipper-export-persist.util";
import { prepareExportMedia } from "../../lib/media/media-preflight.util";
import { resolveFilePlayableUrl } from "../../persistence/tauri-media.util";
import { metadataFieldsFromExportRecord } from "../../hooks/clipper-pipeline/export-manifest-resolve.util";
import { withClipperProjectWrite } from "../../persistence/project-write-lifecycle.util";
import { renderProgressKey } from "../../shared/render-progress.util";
import {
  createRenderFailureReporter,
  type RenderDiagnostics,
  type RenderFailureDetails,
  type RenderFailureReporter,
} from "../../shared/render-failure-report.util";

export interface RenderStageInput {
  projectId: string;
  enabledFormatIds: string[];
}

export interface RenderClipJobInput {
  projectId: string;
  clipIndex: number;
  enabledFormatIds: string[];
  filenameStem: string;
  filenameTemplate: string;
  /** Render-input fingerprint stored with each export (see render-signature.util). */
  renderSignature?: string;
}

function trackPreviewUrl(previewUrl: string, previewUrls: string[]): void {
  if (previewUrl.startsWith("blob:")) {
    previewUrls.push(previewUrl);
  }
}

interface PreparedFormatRender {
  formatDef: ClipperFormatDef;
  diagnostics: RenderFailureDetails;
  width: number;
  height: number;
  exportedAt: Date;
  exportId: string;
  sink: Awaited<ReturnType<typeof createClipperExportSink>>;
  /** Set when the output file could not be opened; the format then fails on its own. */
  prepareFailure: { error: unknown } | null;
  endTimer: () => void;
}

/** Resolves the output size and opens the export file for one format. Never throws. */
async function prepareFormatRender(
  formatDef: ClipperFormatDef,
  frameContext: ClipperFrameContext,
  input: { projectId: string; clipIndex: number; filenameStem: string; filenameTemplate: string },
  runId: string,
): Promise<PreparedFormatRender> {
  const diagnostics: RenderFailureDetails = {
    clipIndex: input.clipIndex,
    formatId: formatDef.id,
    quality: frameContext.settings.formats.quality,
    resolutionCap: frameContext.settings.formats.resolutionCap,
  };
  const endTimer = clipperTimer(`pipeline[${runId}]: render ${formatDef.id}`);
  const prepared: PreparedFormatRender = {
    formatDef, diagnostics, width: 0, height: 0, exportedAt: new Date(), exportId: createClipperExportId(),
    sink: null, prepareFailure: null, endTimer,
  };
  try {
    const { width, height } = resolveClipperOutputSize(formatDef, frameContext.settings.formats.resolutionCap);
    diagnostics.requestedWidth = prepared.width = width;
    diagnostics.requestedHeight = prepared.height = height;
    const fileName = buildClipperExportFileName(
      input.filenameTemplate,
      input.filenameStem,
      formatDef.id,
      input.clipIndex,
      prepared.exportedAt,
    );
    prepared.sink = await createClipperExportSink(input.projectId, fileName);
  } catch (error) {
    prepared.prepareFailure = { error };
  }
  return prepared;
}

/** Finalizes a successfully encoded format: closes the file and registers the export. */
async function finishFormatResult(
  prepared: PreparedFormatRender,
  encodeResult: RenderClipperResult,
  clip: ClipperGeneratedClip,
  /** Overall envelope (min start, max end) across clipWindow.segments — for display/manifest metadata only. */
  envelope: { startSec: number; endSec: number },
  input: { projectId: string; clipIndex: number; renderSignature?: string },
  previewUrls: string[],
): Promise<ClipperFormatResult> {
  const { formatDef, sink, width, height, exportId, exportedAt } = prepared;
  if (encodeResult.kind === "disk-encoded" && sink) {
    const disk = await sink.finalize();
    trackPreviewUrl(disk.previewUrl, previewUrls);
    const exportedAtIso = exportedAt.toISOString();
    const result: ClipperFormatResult = {
      id: exportId,
      formatId: formatDef.id,
      platform: formatDef.platform,
      label: formatDef.label,
      width,
      height,
      fileSize: disk.fileSize,
      previewUrl: disk.previewUrl,
      clipIndex: input.clipIndex,
      exportedAt: exportedAtIso,
      clipStartSec: envelope.startSec,
      clipEndSec: envelope.endSec,
      relativePath: disk.relativePath,
      renderSignature: input.renderSignature,
      displayPath: disk.displayPath,
      filePath: disk.filePath,
      file: disk.file,
    };
    const dbRecord = await persistClipperExport(input.projectId, clip, {
      id: exportId,
      clipIndex: input.clipIndex,
      formatId: formatDef.id,
      fileName: sink.fileName,
      relativePath: disk.relativePath,
      width,
      height,
      fileSize: disk.fileSize,
      exportedAt: exportedAtIso,
      clipStartSec: envelope.startSec,
      clipEndSec: envelope.endSec,
      renderSignature: input.renderSignature,
    }, result);
    return { ...result, ...metadataFieldsFromExportRecord(dbRecord) };
  }

  if (encodeResult.kind !== "memory") {
    throw new Error("Disk export sink was unavailable.");
  }

  if (isTauri()) {
    throw new Error(
      "Disk export sink was unavailable. Export was not saved, check storage permissions and retry.",
    );
  }

  const previewUrl = URL.createObjectURL(encodeResult.blob);
  trackPreviewUrl(previewUrl, previewUrls);
  const exportedAtIso = exportedAt.toISOString();
  return {
    id: exportId,
    formatId: formatDef.id,
    platform: formatDef.platform,
    label: formatDef.label,
    width,
    height,
    fileSize: encodeResult.blob.size,
    previewUrl,
    clipIndex: input.clipIndex,
    exportedAt: exportedAtIso,
    clipStartSec: envelope.startSec,
    clipEndSec: envelope.endSec,
    renderSignature: input.renderSignature,
    blob: encodeResult.blob,
  };
}

export interface RenderClipJobOutcome {
  /** Formats that finished (already written to disk / DB), even when a sibling format failed. */
  results: ClipperFormatResult[];
  /** First non-abort failure among the formats, or null. */
  error: unknown;
}

/** Renders all enabled export formats for one generated clip (windowed from range file). */
async function renderClipJob(
  session: ClipperSession,
  frameContext: ClipperFrameContext,
  input: RenderClipJobInput,
  reporter: PipelineReporter,
  options: { signal: AbortSignal; previewUrls?: string[]; reportFailure?: RenderFailureReporter },
): Promise<RenderClipJobOutcome> {
  const clip = findClipByIndex(session.clips, input.clipIndex);
  if (!clip) throw new Error(`Clip ${input.clipIndex} not found.`);

  if (!session.rangeTrimmedFile) throw new Error("Range video is not ready, cannot render.");
  const formats = CLIPPER_FORMAT_DEFS.filter((f) => input.enabledFormatIds.includes(f.id));
  if (formats.length === 0) throw new Error("Select at least one export format.");
  let rangeFile: File;
  try {
    rangeFile = await prepareExportMedia(session.rangeTrimmedFile, input.projectId, options.signal, (ratio) => {
      reporter.stage("rendering", "Preparing a compatible video copy…");
      reporter.stageProgress(ratio);
    });
    if (rangeFile !== session.rangeTrimmedFile) {
      const videoUrl = await resolveFilePlayableUrl(rangeFile);
      options.signal.throwIfAborted();
      session.rangeTrimmedFile = rangeFile;
      session.rangeTrimmedVideoUrl = videoUrl;
    }
  } catch (error) {
    options.reportFailure?.(error, { stage: "preflight" }, options.signal);
    throw error;
  }

  const runId = `render-clip-${input.clipIndex}-${Date.now()}`;
  const endRun = clipperTimer(`pipeline[${runId}]: render clip ${input.clipIndex}`);
  const previewUrls = options.previewUrls ?? [];
  const reportFailure = options.reportFailure ?? createRenderFailureReporter("batch");

  const clipWindow: ClipperClipWindow = { segments: clip.segments };
  const envelope = { startSec: clip.startSec, endSec: clip.endSec };

  // Open every format's file first; a format that cannot be opened fails alone.
  const prepared = await Promise.all(
    formats.map((formatDef) => prepareFormatRender(formatDef, frameContext, input, runId)),
  );
  const ready = prepared.filter((item) => !item.prepareFailure);
  const outcomes = new Map<PreparedFormatRender, ClipperFormatRenderOutcome>();
  if (ready.length > 0) {
    // One decode of the range file feeds the encoders of all formats for this clip.
    try {
      const rendered = await renderClipperFormats(
        rangeFile,
        ready.map((item) => ({
          formatDef: item.formatDef,
          outputSink: item.sink?.writable,
          onProgress: (ratio: number) =>
            reporter.renderProgress(renderProgressKey(input.clipIndex, item.formatDef.id), ratio),
          onDiagnostics: (details: RenderDiagnostics) => Object.assign(item.diagnostics, details),
        })),
        frameContext,
        { signal: options.signal, clipWindow },
      );
      ready.forEach((item, index) => outcomes.set(item, rendered[index]!));
    } catch (error) {
      for (const item of ready) outcomes.set(item, { ok: false, error });
    }
  }

  const settled: PromiseSettledResult<ClipperFormatResult>[] = [];
  for (const item of prepared) {
    try {
      if (item.prepareFailure) throw item.prepareFailure.error;
      const outcome = outcomes.get(item)!;
      if (!outcome.ok) throw outcome.error;
      const result = await finishFormatResult(item, outcome.result, clip, envelope, input, previewUrls);
      item.endTimer();
      settled.push({ status: "fulfilled", value: result });
    } catch (error) {
      reportFailure(error, item.diagnostics, options.signal);
      if (item.sink) await item.sink.abort().catch(() => {});
      settled.push({ status: "rejected", reason: error });
    }
  }

  const results: ClipperFormatResult[] = [];
  let error: unknown = null;
  for (const item of settled) {
    if (item.status === "fulfilled") {
      results.push(item.value);
    } else {
      if (item.reason instanceof ClipperExportRegistrationError) results.push(item.reason.result);
      if (!options.signal.aborted) error ??= item.reason;
    }
  }

  endRun();
  return { results, error };
}

export function runRenderClipJob(
  session: ClipperSession,
  frameContext: ClipperFrameContext,
  input: RenderClipJobInput,
  reporter: PipelineReporter,
  options: { signal: AbortSignal; previewUrls?: string[]; reportFailure?: RenderFailureReporter },
): Promise<RenderClipJobOutcome> {
  return withClipperProjectWrite(input.projectId, options.signal, (signal) =>
    renderClipJob(session, frameContext, input, reporter, { ...options, signal }));
}
