import {
  getClipperDetectorVersion,
  hydrateFaceSampleCache,
  prefillFaceSampleCache,
  serializeFaceSampleCache,
} from "../../engine/reframe";
import { clipperLog, clipperMeasureSync, clipperTimer, clipperWarn } from "../../shared/logger.util";
import { FaceActionBenchmark } from "../../shared/face-action-benchmark.util";
import { getNativeFilePath } from "../../platform/native-source.util";
import {
  clipperFaceDataRelativePath,
  readClipperFaceDetections,
  writeClipperFaceActionBenchmark,
  writeClipperFaceDetections,
} from "../../persistence/project-data-files.util";
import {
  clipperPipelineService,
  markClipperStepActive,
  markClipperStepCompleted,
} from "../../persistence/pipeline-api.util";
import type { PipelineReporter } from "../reporter.util";
import type { ClipperSession } from "../session.util";
import { isRestoredClipAnalysisValid } from "../is-restored-analysis-valid.util";

export interface AnalyzeFacesStageInput {
  projectId: string;
  mediaFileId: string;
  snappedStart: number;
  end: number;
  skipFaceDetect: boolean;
  skipSubjectAnalysis: boolean;
  runId: string;
}

/** Maps WinML native phases to the same stageDetail UX used by transcription. */
function stageDetailForNativePhase(
  phase: string,
  ratio: number,
): { label: string; progress: number | null } {
  switch (phase) {
    case "initializing":
      return { label: "Initializing vision", progress: null };
    case "decoding":
      return { label: "Decoding video", progress: ratio };
    case "draining":
      return { label: "Finishing detections", progress: ratio };
    case "speaker":
      return { label: "Detecting active speaker", progress: ratio };
    case "inferencing":
    case "complete":
      return { label: "Detecting faces & tracking action", progress: ratio };
    default:
      return { label: "Detecting faces & tracking action", progress: ratio };
  }
}

/** Runs or restores whole-clip face pre-analysis and persists results. */
export async function runAnalyzeFacesStage(
  session: ClipperSession,
  input: AnalyzeFacesStageInput,
  reporter: PipelineReporter,
  options: { signal: AbortSignal },
): Promise<{ faceDetectSkipped: boolean }> {
  if (session.skipAutoReframing) return { faceDetectSkipped: true };

  const { projectId, mediaFileId, snappedStart, end, skipFaceDetect, skipSubjectAnalysis, runId } = input;
  let faceDetectSkipped = false;

  if (skipFaceDetect) {
    reporter.stage("analyzing-faces", "Restoring face analysis from disk…");
    reporter.faceProgress(0);
    reporter.stageProgress(null);
    reporter.stageDetail("Restoring face analysis", null);

    const endReadFace = clipperTimer(`pipeline[${runId}]: resume face-read`);
    const blob = await readClipperFaceDetections(projectId, runId);
    endReadFace();
    const detectorVersion = getClipperDetectorVersion();
    const blobValid = blob?.engine !== "wasm" && isRestoredClipAnalysisValid(blob, {
      start: snappedStart,
      end,
      version: detectorVersion,
      blobVersion: blob?.detectorVersion,
    });

    if (blobValid && blob) {
      clipperMeasureSync(
        `pipeline[${runId}]: resume face-hydrate`,
        () => hydrateFaceSampleCache(session.faceCache!, blob),
        () => ({ sampleCount: blob.samples.length }),
      );
      faceDetectSkipped = true;
      reporter.stageDetail("Restoring face analysis", 1);
      clipperLog(`pipeline[${runId}]: restored face cache`, {
        sampleCount: blob.samples.length,
      });
    } else {
      clipperWarn(`pipeline[${runId}]: face blob missing or stale — re-running detect`);
    }
  }

  session.pendingSubjectExtraction = null;

  if (!faceDetectSkipped || !skipSubjectAnalysis) {
    reporter.stage(
      "analyzing-faces",
      faceDetectSkipped ? "Analyzing motion and important subjects…" : "Detecting faces…",
    );
    if (!faceDetectSkipped) {
      await markClipperStepActive(projectId, "analyze_faces", { progress: 0 });
      reporter.faceProgress(0);
      reporter.stageProgress(null);
    }
    reporter.stageDetail("Initializing vision", null);
    let lastNativePhase = "initializing";

    if (!session.faceActionBenchmark) {
      session.faceActionBenchmark = new FaceActionBenchmark();
      session.faceActionBenchmark.setMeta("runId", runId);
      session.faceActionBenchmark.setMeta("projectId", projectId);
      session.faceActionBenchmark.setMeta("clipStartSec", snappedStart);
      session.faceActionBenchmark.setMeta("clipEndSec", end);
      session.faceActionBenchmark.setMeta("faceDetectSkipped", faceDetectSkipped);
      session.faceActionBenchmark.setMeta("skipSubjectAnalysis", skipSubjectAnalysis);
    }
    const benchmark = session.faceActionBenchmark;
    benchmark.enterPhase(faceDetectSkipped ? "subject-extraction-only" : "face-subject-analysis");

    const endFaceAnalysis = clipperTimer(`pipeline[${runId}]: face+subject analysis`);
    const nativePath = getNativeFilePath(session.rangeTrimmedFile ?? session.sourceFile);
    if (!nativePath) {
      throw new Error("Smart crop requires a native trimmed video path.");
    }

    const summary = await prefillFaceSampleCache(session.rangeTrimmedFile!, session.faceCache!, {
      signal: options.signal,
      nativeSource: { filePath: nativePath, startTime: snappedStart, endTime: end },
      ingestFaces: !faceDetectSkipped,
      detectActiveSpeaker: !!session.detectActiveSpeaker && !skipSubjectAnalysis,
      onPhase: (message) => reporter.stage("analyzing-faces", message),
      onNativePhase: (phase) => {
        benchmark.enterPhase(phase);
        // "winml" is a synthetic start marker from prefill — not a UI sub-phase.
        if (phase === "winml") return;
        lastNativePhase = phase;
        const detail = stageDetailForNativePhase(phase, 0);
        reporter.stageDetail(detail.label, detail.progress);
      },
      onProgress: (ratio) => {
        if (!faceDetectSkipped) reporter.faceProgress(ratio);
        const detail = stageDetailForNativePhase(lastNativePhase, ratio);
        reporter.stageDetail(detail.label, detail.progress);
      },
      onEta: (etaSeconds) => reporter.eta(etaSeconds),
    });
    endFaceAnalysis();

    if (summary.activeSpeaker) {
      const speaker = summary.activeSpeaker;
      benchmark.setMeta("activeSpeakerElapsedMs", speaker.elapsedMs);
      benchmark.setMeta("activeSpeakerDecodeMs", speaker.decodeMs);
      benchmark.setMeta("activeSpeakerFeaturesMs", speaker.featuresMs);
      benchmark.setMeta("activeSpeakerInferenceMs", speaker.inferenceMs);
      benchmark.setMeta("activeSpeakerAnalyzedSeconds", Number(speaker.analyzedSeconds.toFixed(3)));
      benchmark.setMeta("activeSpeakerWindows", speaker.windows);
      benchmark.setMeta("activeSpeakerSkippedBlocks", speaker.skippedBlocks);
      benchmark.setMeta("activeSpeakerPeakWorkingSetMib", speaker.peakWorkingSetMib);
      benchmark.setMeta("activeSpeakerScoredSamples", speaker.samples.length);
      benchmark.setMeta("activeSpeakerDisabledReason", speaker.disabledReason ?? null);
    }
    benchmark.setMeta("engine", summary.engine);
    benchmark.setMeta("faceDevice", summary.faceDevice);
    benchmark.setMeta("objectDevice", summary.objectDevice);
    benchmark.setMeta("poseDevice", summary.poseDevice);
    benchmark.setMeta("faceSampleCount", summary.faceSampleCount);
    benchmark.setMeta("subjectSampleCount", summary.subjectSampleCount);
    benchmark.setNativeMetrics(summary.metrics as unknown as Record<string, unknown>);
    benchmark.enterPhase("post-face");

    if (options.signal.aborted) {
      throw new DOMException("Conversion aborted", "AbortError");
    }

    if (!skipSubjectAnalysis) {
      session.pendingSubjectExtraction = {
        engine: summary.engine,
        detections: summary.subjectSamples,
        trackerVersion: summary.trackerVersion,
        sceneCutTimestamps: summary.sceneCutTimestamps,
        sourceFrameRate: summary.sourceFrameRate,
        hasSolidColorBackground: summary.hasSolidColorBackground,
        solidBackgroundColor: summary.solidBackgroundColor,
        staticFeatureSamples: summary.staticFeatureSamples,
        contentRect: summary.contentRect,
      };
    }
  }

  const endPostFace = clipperTimer(`pipeline[${runId}]: post-face total`);
  const benchmark = session.faceActionBenchmark;

  if (!faceDetectSkipped) {
    benchmark?.enterPhase("post-face-serialize");
    const faceBlob = clipperMeasureSync(
      `pipeline[${runId}]: post-face — serialize`,
      () => serializeFaceSampleCache(session.faceCache!, snappedStart, end),
      (blob) => ({ sampleCount: blob.samples.length }),
    );
    benchmark?.enterPhase("post-face-write");
    const localDataPath = clipperFaceDataRelativePath(projectId);
    const endWriteFace = clipperTimer(`pipeline[${runId}]: post-face — write face blob`);
    await writeClipperFaceDetections(projectId, faceBlob);
    endWriteFace();

    benchmark?.enterPhase("post-face-api");
    const endApi = clipperTimer(`pipeline[${runId}]: post-face — api + metadata`);
    await clipperPipelineService.upsertFaceAnalysis(projectId, {
      mediaFileId,
      clipStart: snappedStart,
      clipEnd: end,
      detectorVersion: faceBlob.detectorVersion,
      sampleCount: faceBlob.samples.length,
      localDataPath,
      status: "completed",
    });
    await markClipperStepCompleted(projectId, "analyze_faces", {
      sampleCount: faceBlob.samples.length,
      detectorVersion: faceBlob.detectorVersion,
    });
    endApi();
  } else {
    const endApi = clipperTimer(`pipeline[${runId}]: post-face — api + metadata`);
    endApi();
  }

  endPostFace();
  if (input.skipSubjectAnalysis && session.faceActionBenchmark) {
    await writeClipperFaceActionBenchmark(projectId, session.faceActionBenchmark.toTxt());
    session.faceActionBenchmark = null;
  }
  if (input.skipSubjectAnalysis) {
    reporter.stageDetail(null, null);
  }
  return { faceDetectSkipped };
}
