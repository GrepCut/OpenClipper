import { activeSpeakerAnalyzerVersion } from "../../engine/autoflip/config/config.constants";
import {
  buildAutoFlipTrack,
  primaryAspectTrackSampleCount,
} from "../../engine/autoflip/build-track.util";
import { compactSmartCropForRuntime } from "../../engine/render/compact-smart-crop.util";
import { augmentFaceSamplesWithDetectedHeads } from "../../engine/reframe/collage";
import { CLIPPER_FORMAT_DEFS } from "../../shared/formats.util";
import { aspectRatioFromId } from "../../lib/media/video-draw.util";
import { yieldToMain } from "../../shared/yield-to-main.util";
import {
  clipperSmartCropDataRelativePath,
  readClipperSmartCropAnalysis,
  writeClipperAutoFlipInput,
  writeClipperFaceActionBenchmark,
  writeClipperSmartCropAnalysis,
} from "../../persistence/project-data-files.util";
import { clipperLog } from "../../shared/logger.util";
import { markClipperStepActive, markClipperStepCompleted } from "../../persistence/pipeline-api.util";
import type { PipelineReporter } from "../reporter.util";
import type { ClipperSession } from "../session.util";
import { isRestoredSmartCropAnalysisValid } from "../is-restored-analysis-valid.util";
import { isClipperRuntimeSmartCropBlob } from "../../shared/smart-crop.util";
import type {
  ClipperSmartCropBlob,
  PoseSubject,
  SubjectDetection,
  SubjectDetectionSample,
} from "../../shared/smart-crop.util";

export interface AnalyzeSubjectsInput {
  projectId: string;
  clipStart: number;
  clipEnd: number;
  skipSubjectAnalysis: boolean;
  enabledFormatIds?: string[];
}

function isValidRestoredBlob(
  blob: Awaited<ReturnType<typeof readClipperSmartCropAnalysis>>,
  start: number,
  end: number,
  detectActiveSpeaker: boolean,
): boolean {
  if (blob?.engine === "wasm") return false;
  return isRestoredSmartCropAnalysisValid(blob, {
    start,
    end,
    version: activeSpeakerAnalyzerVersion(detectActiveSpeaker),
    blobVersion: blob?.analyzerVersion,
    smoothing: "smooth",
  });
}

function frameDimensions(session: ClipperSession): { frameWidth: number; frameHeight: number } {
  const faceSample = session.faceCache?.sortedSamples()[0];
  if (faceSample?.frameW && faceSample?.frameH) {
    return { frameWidth: faceSample.frameW, frameHeight: faceSample.frameH };
  }
  return { frameWidth: 1920, frameHeight: 1080 };
}

function synthesizeDetectionsFromSmartCrop(
  blob: ClipperSmartCropBlob,
): SubjectDetectionSample[] {
  if (!blob.importanceSamples || blob.importanceSamples.length === 0) return [];
  return blob.importanceSamples.map((sample) => {
    const detections: SubjectDetection[] = [];
    const poseSubjects: PoseSubject[] = [];

    for (const region of sample.regions) {
      if (
        region.kind === "person" ||
        region.kind === "head" ||
        region.kind === "face" ||
        region.kind === "speaker"
      ) {
        detections.push({
          box: region.box,
          label: region.kind === "head" ? "head" : "person",
          score: region.confidence ?? 0.9,
          trackId: region.trackId,
          predicted: region.predicted,
        });
      }
      if (region.kind === "head") {
        poseSubjects.push({
          headBox: region.box,
          box: region.contentBox ?? region.box,
          score: region.confidence ?? 0.9,
          trackId: region.trackId,
          predicted: region.predicted,
        });
      }
    }

    return {
      time: sample.time,
      detections,
      poseSubjects,
      sceneCut: sample.cut,
    };
  });
}

function synthesizeDetectionsFromFaceCache(faceSamples: ReturnType<NonNullable<ClipperSession["faceCache"]>["sortedSamples"]>): SubjectDetectionSample[] {
  return faceSamples.map((sample) => {
    const frameW = sample.frameW || 1920;
    const frameH = sample.frameH || 1080;
    const autoflipFaces = sample.faces.map((f) => ({
      box: {
        x: Math.max(0, Math.min(1, f.x / frameW)),
        y: Math.max(0, Math.min(1, f.y / frameH)),
        width: Math.max(0, Math.min(1, f.width / frameW)),
        height: Math.max(0, Math.min(1, f.height / frameH)),
      },
      keypoints: [],
    }));
    const detections = autoflipFaces.map((f) => ({
      box: f.box,
      label: "person",
      score: 0.9,
      detectorSource: "pose" as const,
    }));
    return {
      time: sample.time,
      detections,
      autoflipFaces,
      sceneCut: sample.sceneCut,
    };
  });
}

function cropAspectRatios(enabledFormatIds?: string[]): Record<string, number> {
  const enabled = enabledFormatIds?.length ? new Set(enabledFormatIds) : null;
  return Object.fromEntries(
    CLIPPER_FORMAT_DEFS
      .filter((format) => format.mode === "crop" && (!enabled || enabled.has(format.id)))
      .map((format) => [format.id, aspectRatioFromId(format.aspectId)]),
  );
}

export async function runAnalyzeSubjectsStage(
  session: ClipperSession,
  input: AnalyzeSubjectsInput,
  reporter: PipelineReporter,
  options: { signal: AbortSignal },
): Promise<void> {
  if (session.skipAutoReframing) {
    await markClipperStepCompleted(input.projectId, "preview_ready");
    return;
  }

  reporter.stage("analyzing-subjects", "Restoring smart crop analysis…");
  reporter.subjectProgress(0);
  if (input.skipSubjectAnalysis) {
    reporter.stageDetail("Restoring smart crop analysis", null);
    const restored = await readClipperSmartCropAnalysis(input.projectId);
    if (isValidRestoredBlob(restored, input.clipStart, input.clipEnd, !!session.detectActiveSpeaker)) {
      session.smartCropAnalysis = restored;
      const faceCacheSamples = session.faceCache?.sortedSamples() ?? [];
      if (faceCacheSamples.length > 0) {
        const detections =
          restored && !isClipperRuntimeSmartCropBlob(restored) && restored.importanceSamples?.length
            ? synthesizeDetectionsFromSmartCrop(restored)
            : synthesizeDetectionsFromFaceCache(faceCacheSamples);
        session.collageFaceSamples = augmentFaceSamplesWithDetectedHeads(
          faceCacheSamples,
          detections,
        );
      }
      session.faceRenderCache = null;
      reporter.subjectProgress(1);
      reporter.stageDetail("Restoring smart crop analysis", 1);
      await markClipperStepCompleted(input.projectId, "preview_ready");
      await writeFaceActionBenchmarkIfPresent(session, input.projectId);
      reporter.stageDetail(null, null);
      return;
    }
  }

  await markClipperStepActive(input.projectId, "analyze_subjects", { progress: 0 });
  reporter.stage("analyzing-subjects", "Building AutoFlip reframe track…");
  reporter.stageDetail("Building AutoFlip reframe track", null);

  const benchmark = session.faceActionBenchmark;
  benchmark?.enterPhase("subject-detection-await");

  const pending = session.pendingSubjectExtraction ?? null;
  session.pendingSubjectExtraction = null;
  const faceCacheSamples = session.faceCache?.sortedSamples() ?? [];
  let detections = pending?.detections ?? [];
  if (detections.length === 0 && faceCacheSamples.length > 0) {
    detections = synthesizeDetectionsFromFaceCache(faceCacheSamples);
  }
  const degradedReason = pending?.degradedReason
    ?? detections.find((sample) => sample.degradedReason)?.degradedReason;

  if (detections.length === 0) {
    session.smartCropAnalysis = null;
    await markClipperStepCompleted(input.projectId, "analyze_subjects", {
      analyzerVersion: activeSpeakerAnalyzerVersion(session.detectActiveSpeaker),
      modelId: null,
      sampleCount: 0,
      localDataPath: null,
      degradedReason: degradedReason ?? "WinML subject analysis did not return detections.",
    });
    await markClipperStepCompleted(input.projectId, "preview_ready");
    reporter.subjectProgress(1);
    await writeFaceActionBenchmarkIfPresent(session, input.projectId);
    reporter.stageDetail(null, null);
    return;
  }

  reporter.subjectProgress(0.95);
  // Let React paint the indeterminate AutoFlip label before the sync build.
  await yieldToMain();
  if (options.signal.aborted) {
    throw new DOMException("Conversion aborted", "AbortError");
  }
  benchmark?.enterPhase("autoflip-track-build");

  const { frameWidth, frameHeight } = frameDimensions(session);
  const autoFlipInput: Parameters<typeof buildAutoFlipTrack>[0] = {
    clipStart: input.clipStart,
    clipEnd: input.clipEnd,
    detections,
    faces: session.faceCache?.sortedSamples() ?? [],
    sceneCuts: pending?.sceneCutTimestamps ?? [],
    hasSolidColorBackground: pending?.hasSolidColorBackground,
    solidBackgroundColor: pending?.solidBackgroundColor ?? undefined,
    staticFeatureSamples: pending?.staticFeatureSamples,
    importanceSignals: pending?.importanceSignals,
    contentRect: pending?.contentRect,
    targetAspectRatios: cropAspectRatios(input.enabledFormatIds),
    sourceFrameRate: pending?.sourceFrameRate,
    trackerVersion: pending?.trackerVersion,
    frameWidth,
    frameHeight,
    degradedReason,
    enhancedIdentityFusion: true,
  };
  if (import.meta.env.DEV || import.meta.env.VITE_CLIPPER_REPLAY_DUMP === "1") {
    // Lets scripts/replay-autoflip.ts re-run framing offline without a new
    // multi-minute native analysis. Dev builds and the fast preview build
    // (`tauri:build:fast`, OPEN_CLIPPER_REPLAY_DUMP=1 via vite.config define)
    // write it; release builds never do.
    await writeClipperAutoFlipInput(input.projectId, autoFlipInput).catch((error) =>
      clipperLog("autoflip replay input not written", { error: String(error) }));
  }
  const blob = buildAutoFlipTrack(autoFlipInput);
  blob.engine = session.faceCache?.analysisEngine ?? pending?.engine ?? "winml";
  blob.analyzerVersion = activeSpeakerAnalyzerVersion(session.detectActiveSpeaker);
  if (blob.activeSpeakerTelemetry) {
    const telemetry = blob.activeSpeakerTelemetry;
    benchmark?.setMeta("activeSpeakerPolicyEnabled", telemetry.enabled);
    benchmark?.setMeta("activeSpeakerPolicyEvaluatedWindows", telemetry.evaluatedWindows);
    benchmark?.setMeta("activeSpeakerPolicySwitches", telemetry.speakerSwitches);
    benchmark?.setMeta("activeSpeakerPolicyAmbiguousWindows", telemetry.ambiguousWindows);
    benchmark?.setMeta("activeSpeakerPolicyDutyCycle", Number(telemetry.asdDutyCycle.toFixed(4)));
    benchmark?.setMeta("activeSpeakerPolicyDisabledReason", telemetry.disabledReason ?? null);
  }
  const runtimeAnalysis = compactSmartCropForRuntime(blob);
  session.smartCropAnalysis = runtimeAnalysis;
  session.collageFaceSamples = augmentFaceSamplesWithDetectedHeads(
    session.faceCache?.sortedSamples() ?? [],
    detections,
  );
  session.faceRenderCache = null;
  benchmark?.enterPhase("smart-crop-persist");
  await writeClipperSmartCropAnalysis(input.projectId, runtimeAnalysis);
  await markClipperStepCompleted(input.projectId, "analyze_subjects", {
    analyzerVersion: blob.analyzerVersion,
    modelId: blob.modelId,
    sampleCount: primaryAspectTrackSampleCount(blob),
    localDataPath: clipperSmartCropDataRelativePath(input.projectId),
    degradedReason: degradedReason ?? null,
  });
  await markClipperStepCompleted(input.projectId, "preview_ready");
  reporter.subjectProgress(1);
  reporter.stageDetail("Building AutoFlip reframe track", 1);
  await writeFaceActionBenchmarkIfPresent(session, input.projectId);
  reporter.stageDetail(null, null);
}

async function writeFaceActionBenchmarkIfPresent(session: ClipperSession, projectId: string): Promise<void> {
  const benchmark = session.faceActionBenchmark;
  if (!benchmark) return;
  benchmark.setMeta("subjectSampleCountFinal", session.smartCropAnalysis ? primaryAspectTrackSampleCount(session.smartCropAnalysis) : 0);
  await writeClipperFaceActionBenchmark(projectId, benchmark.toTxt());
  session.faceActionBenchmark = null;
}
